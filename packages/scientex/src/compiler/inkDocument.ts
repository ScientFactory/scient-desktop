import { withBodyMathNames } from "./inkMathExpansion";
import { isBalancedLatexSlice, withoutVisualComments } from "./syntax";
import { escapeText } from "./tokens";
import { sourceContext } from "./inkSourceContext";
import { macroOrigins, projectBlockMacros } from "./inkBlockMacros";
import { loopOffsets, projectInkBlocks } from "./inkLoopProjection";
import { latexRunningPageStyle, latexRunningPageFields } from "../latexPageLayouts";
import { latexGraphicsPaths } from "../latexGraphics";
import { planSourceInsertion, type SourceInsertion } from "./inkSourceInsertion";
import {
  latexPreambleEnd,
  latexSourceArgument,
  latexNeedsArgumentSeparator,
  latexNeedsCommandSeparator,
  latexNeedsTokenGroup,
} from "../latexSourceSyntax";
import { latexVisualFontMetrics, latexVisualLayoutProfile } from "../latexVisualLayout";
import { citationTarget, inkContext, numbersDisplays } from "./inkProse";
import { sameDisplayTags } from "./inkDisplayTags";
import { mayCite, sameCitations, type InkBibliography } from "./inkCitations";
import { type InkDocument, type InkPoint } from "../display";
import {
  latexOwnedSourcePatch,
  type LatexEditorSourceSnapshot,
  type LatexSourceEdit,
  type LatexOwnedSourcePatch,
  type LatexVisualEditRequest,
} from "../latexSourceEditPlan";
import {
  numericCellRefuses,
  compileScientex,
  type LatexVisualDocument,
} from "../latexVisualDocument";
import { openFrontMatter, plainTitle, splitsFrontMatter } from "./inkTitle";
import {
  changedOnlyWords,
  localInverse,
  localRequest,
  normalizeLocalInsertion,
  rememberBlanks,
  samePatchedSource,
  reconcileGap,
} from "./inkLocalEdit";
import { mathSymbol, symbolChoices } from "./inkParse";
import {
  hasTypedSpaces,
  rememberTyped,
  typedRangesAfter,
  unsafe,
  unsafeFieldText,
  type SourceRange,
} from "./inkFields";
import { type Entry, describe } from "./inkProjection";
import { protectedBlockLabel } from "./inkProtected";
import {
  restoredSteps,
  restoredProjectSteps,
  type FileDelta,
  structuralTarget,
  replayEdit,
  type Delta,
  type HistoryStep,
  type StructuralStep,
} from "./inkStructuralHistory";
import {
  type SourceOwner,
  type SourceSessionHistory,
  type Owner,
  type Step,
  plain,
  editTarget,
  type EditContext,
} from "./inkEditContext";
import {
  eraseCellSymbol,
  eraseEmptyMath,
  eraseOperatorPrefix,
  insertMathStructure,
  mathTemplates,
} from "./inkMathInput";
import { editableFragmentLimit } from "./model";
import { createActions } from "./inkActions";
import { createCommand } from "./inkCommands";
import { pointByteOffset, createClipboard, localClipboardSource } from "./inkClipboard";

export type { Owner, VisualProjectSource } from "./inkEditContext";
// Keep history with the live source owner. No callbacks or DOM survive a remount.
// An identical string after a competing edit is not the same revision.
type Retained = {
  owner: SourceOwner;
  generation: number;
  snapshot: LatexEditorSourceSnapshot;
  blocks: Entry[];
  first: number;
  undo: HistoryStep[];
  redo: HistoryStep[];
};
const retained = new WeakMap<SourceSessionHistory, Retained>();
// Only a verified invocation transaction may replace a generated call.
// Retain eligibility for the exact same history step through remounts.
const invocationEdits = new WeakSet<Step>();
// Diffing equal adjacent text on the way back can choose a different
// occurrence. Preserve the exact coordinates used by the saved history.
const inverseDeltas = new WeakMap<HistoryStep, Delta>();

function sameOwner(a: SourceOwner, b: SourceOwner) {
  return (
    a.documentId === b.documentId &&
    a.path === b.path &&
    a.editVersion === b.editVersion &&
    a.files?.length === b.files?.length &&
    (!a.files ||
      a.files.every((f, i) => {
        const g = b.files?.[i];
        return (
          g &&
          g.documentId === f.documentId &&
          g.editVersion === f.editVersion &&
          g.path === f.path &&
          g.contents === f.contents
        );
      }))
  );
}
/** A field edit in block coordinates. `tail` counts unchanged UTF-16 units after the caret. */
type FieldEdit = { from: number; to: number; text: string; tail?: number | undefined };
function joined(items: Entry[]) {
  return items.map((item, i) => item.source + (i === items.length - 1 ? "" : item.gap)).join("");
}
// A Source edit may land on syntax between two fields. Prefer the
// nearest editable character in the same cell when the command disappears.
function sourcePoint(entry: Entry, block: number, at: number): InkPoint {
  let best = { block, field: 0, caret: 0 };
  let distance = Infinity;
  for (const [field, offset] of entry.ranges.entries()) {
    const owner = entry.owners[field];
    const caret = Math.max(0, Math.min(at - offset, entry.view.fields[field]!.text.length));
    const outside = owner && (at < owner.loc.from || at > owner.loc.to);
    const delta = Math.abs(offset + caret - at) + (outside ? entry.source.length : 0);
    if (delta < distance) {
      best = { block, field, caret };
      distance = delta;
      if (!distance) break;
    }
  }
  return best;
}

// The words of a title are text, even when they name a layout option.
function withoutTitles(source: string) {
  let result = "";
  let at = 0;
  for (const { 0: command, index } of source.matchAll(
    /\\title(?![A-Za-z@])\s*(?:\[[^\][]*\]\s*)?/gu,
  )) {
    const argument = index < at ? null : latexSourceArgument(source, index + command.length);
    if (!argument) continue;
    result += source.slice(at, index);
    at = argument.end;
  }
  return result + source.slice(at);
}

function projectionLayout(initial: LatexEditorSourceSnapshot) {
  const preamble = initial.setupSource.slice(0, latexPreambleEnd(initial.setupSource));
  const profile = latexVisualLayoutProfile(initial.setupSource);
  const fontScales = Object.fromEntries(
    Object.entries(latexVisualFontMetrics(profile.baseFontPt)).map(([name, [points]]) => [
      name,
      points / profile.fontSizePt,
    ]),
  );
  const custom =
    profile.ruledTitle ||
    /\\geometry\b|\bgeometry\b|(?:a[345]|letter|legal|executive)paper|landscape|1[12]pt/u.test(
      withoutTitles(preamble),
    );
  const page = custom
    ? {
        width: Math.round(
          (profile.paperWidthIn - profile.marginLeftIn - profile.marginRightIn) * 96,
        ),
        height: Math.round(
          (profile.paperHeightIn - profile.marginTopIn - profile.marginBottomIn) * 96,
        ),
        size: Math.round((21 * profile.fontSizePt) / 10),
      }
    : null;
  const supportedLayout =
    (!page || (page.width >= 160 && page.height >= 100)) &&
    !/\btwocolumn\b|\\(?:setcounter|addtocounter)\s*\{(?:section|subsection|subsubsection|secnumdepth)\}|\\appendix\b/u.test(
      withoutTitles(initial.setupSource),
    );
  const running = latexRunningPageStyle(preamble);
  const graphicsPaths = latexGraphicsPaths(preamble);
  return { preamble, profile, fontScales, page, supportedLayout, running, graphicsPaths };
}

function documentStart(source: string) {
  const opening = /\\begin\s*\{document\}/u.exec(source);
  return opening ? opening.index + opening[0].length : 0;
}

// Ordinary writes update a prefix-sum index. A change in the number of
// paragraphs rebuilds that directory without recompiling untouched blocks.
export function createInkSession(
  doc: LatexVisualDocument,
  initial: LatexEditorSourceSnapshot,
  owner: Owner,
) {
  let { preamble, profile, fontScales, page, supportedLayout, running, graphicsPaths } =
    projectionLayout(initial);
  let bibliography: InkBibliography | undefined;
  const projectBlocks = () => openFrontMatter(projectInkBlocks(doc, preamble), preamble, doc.setup);
  let projected = projectBlocks();
  function readContext(
    list: readonly LatexVisualDocument["blocks"][number][],
    source: string,
    setup: Parameters<typeof inkContext>[4],
  ) {
    const next = inkContext(list, preamble, fontScales, profile, setup, bibliography);
    // A title from another file's preamble, or one a macro or loop produced, has no bytes here.
    const owner = next.title?.edit?.owner;
    const block = owner === undefined ? undefined : list.find(({ id }) => id === owner);
    const local = block
      ? !macroOrigins.has(block) && !loopOffsets.has(block)
      : source.startsWith(preamble);
    return !next.title || local ? next : { ...next, title: { ...next.title, edit: undefined } };
  }
  let context = readContext(
    projected,
    initial.source,
    doc.setup && withBodyMathNames(doc.setup, initial.source, initial.setupSource),
  );
  const prior = owner.history && retained.get(owner.history);
  const resume =
    prior &&
    owner.identity &&
    owner.history?.historyState().generation === prior.generation &&
    sameOwner(owner.identity, prior.owner) &&
    initial.source === prior.snapshot.source &&
    initial.setupSource === prior.snapshot.setupSource
      ? prior
      : null;
  let bodyStart = documentStart(doc.source);
  function describeDocument() {
    return projected.map((b, i) =>
      describe(
        b,
        doc.source.slice(b.to, projected[i + 1]?.from ?? b.to),
        context,
        doc.source.slice(Math.max(i > 0 ? projected[i - 1]!.to : bodyStart, bodyStart), b.from),
      ),
    );
  }
  const blocks = resume?.blocks.slice() ?? describeDocument();
  let first = resume?.first ?? projected[0]?.from ?? 0;
  const eol = doc.source.includes("\r\n") ? "\r\n" : "\n";
  let sums = new Float64Array(0);
  function shift(i: number, delta: number) {
    for (let j = i + 1; j < sums.length; j += j & -j) sums[j] = sums[j]! + delta;
  }
  function index() {
    sums = new Float64Array(blocks.length + 1);
    blocks.forEach((b, i) => shift(i, b.source.length + b.gap.length));
  }
  index();
  function start(i: number) {
    let at = first;
    for (let j = i; j > 0; j -= j & -j) at += sums[j]!;
    return at;
  }
  function sourceStart(index: number) {
    return start(index) + (loopOffsets.get(blocks[index]!.block) ?? 0);
  }
  const undo: HistoryStep[] = resume?.undo.slice() ?? [],
    redo: HistoryStep[] = resume?.redo.slice() ?? [];
  let lastChange: "edit" | "undo" | "redo" = "edit";
  let lastDelta: Delta | undefined;
  function change(source: string, patch: LatexOwnedSourcePatch) {
    lastDelta = {
      start: patch.start,
      removed: source.slice(patch.start, patch.end),
      inserted: patch.replacement,
    };
    lastChange = "edit";
  }
  function rememberInverse(step: HistoryStep) {
    if (!lastDelta) return;
    const { start, removed, inserted } = lastDelta;
    inverseDeltas.set(step, { start, removed: inserted, inserted: removed });
  }
  // Group only contiguous literal insertions, after each individual write
  // has been accepted. Recovery still sees each change in lastDelta.
  let burst: { group: object; step: HistoryStep } | undefined;
  // Persist the same grouping decision as the live stack. The per-write
  // delta stays independent for physical-file range binding.
  let merged: { delta: Delta; prefix: string } | undefined;
  function follows(previous: HistoryStep, step: HistoryStep) {
    if ("replay" in previous || "replay" in step) return "replay" in previous && "replay" in step;
    const a = previous.inverse;
    const b = step.inverse;
    // Adjacency in the assembled paper need not mean adjacency on disk.
    if (a || b) {
      if (
        !a ||
        !b ||
        a.path !== b.path ||
        a.documentId !== b.documentId ||
        b.inserted ||
        a.start + a.removed.length !== b.start
      )
        return false;
    }
    return (
      previous.at === step.at &&
      previous.after.items.length === step.before.items.length &&
      previous.after.items.every((item, i) => item === step.before.items[i]) &&
      previous.after.point.field === step.before.point.field &&
      previous.after.point.caret === step.before.point.caret
    );
  }
  function record(step: HistoryStep, group?: object) {
    merged = undefined;
    const previous = burst?.step;
    if (
      group &&
      burst?.group === group &&
      previous &&
      undo.at(-1) === previous &&
      follows(previous, step) &&
      lastDelta &&
      !lastDelta.removed
    ) {
      const inverse = inverseDeltas.get(previous);
      if (
        inverse &&
        // A burst can begin by replacing a range. Its original bytes stay
        // in the inverse while subsequent insertions extend the new text.
        inverse.start + inverse.removed.length === lastDelta.start
      ) {
        const delta = { ...inverse, removed: inverse.removed + lastDelta.inserted };
        let combined: HistoryStep;
        if ("replay" in previous || "replay" in step) combined = { ...previous, replay: delta };
        else {
          combined = { at: step.at, before: previous.before, after: step.after };
          if (previous.inverse && step.inverse)
            combined.inverse = {
              ...previous.inverse,
              removed: previous.inverse.removed + step.inverse.removed,
            };
          if (
            previous.fieldRange &&
            step.fieldRange &&
            previous.fieldRange.from === step.fieldRange.from
          )
            combined.fieldRange = { ...previous.fieldRange, afterEnd: step.fieldRange.afterEnd };
          if (invocationEdits.has(previous)) invocationEdits.add(combined);
        }
        inverseDeltas.set(combined, delta);
        merged = { delta: lastDelta, prefix: inverse.removed };
        undo[undo.length - 1] = combined;
        burst = { group, step: combined };
        redo.length = 0;
        return;
      }
    }
    burst = group ? { group, step } : undefined;
    if (undo.length >= 500) undo.shift();
    rememberInverse(step);
    undo.push(step);
    redo.length = 0;
  }
  let snapshot = initial,
    revision = 0,
    writing = false;
  const stale = initial.source !== doc.source;
  const observers = new Set<Parameters<InkDocument["subscribe"]>[0]>();
  function write(step: Step, action: "edit" | "undo" | "redo", range?: FieldEdit, group?: object) {
    const forward = action !== "undo";
    const i = step.at;
    const before = forward ? step.before : step.after;
    const after = forward ? step.after : step.before;
    if (stale || writing || !before.items.every((b, j) => blocks[i + j] === b)) return false;
    if (!invocationEdits.has(step) && before.items.some((item) => macroOrigins.has(item.block)))
      return false;
    // Removing a block leaves its trailing separator in the physical file.
    // Keep that space in the index and put the block back before it on undo.
    const removedGap = !after.items.length ? (before.items.at(-1)?.gap ?? "") : "";
    const restoredGap = !before.items.length ? (after.items.at(-1)?.gap ?? "") : "";
    const at = start(i) - restoredGap.length,
      old = snapshot.source;
    const original = joined(before.items) + (before.trailing ?? ""),
      value = joined(after.items) + (after.trailing ?? "");
    if (at < 0 || old.slice(at, at + original.length) !== original) return false;
    if (restoredGap && !old.startsWith(restoredGap, at)) return false;
    const patch = range
      ? latexOwnedSourcePatch(
          old,
          at + range.from,
          at + range.to,
          range.text,
          undefined,
          range.tail,
        )
      : latexOwnedSourcePatch(
          old,
          at,
          at + original.length,
          value,
          undefined,
          group && step.selection?.suffix,
        );
    if (!patch) return false;
    const project = owner.read?.();
    if (owner.read && project?.editorSnapshot !== snapshot) return false;
    const request = localRequest(project, snapshot, step, forward, at, original.length, patch);
    if (!request) return false;
    writing = true;
    try {
      const result = owner.write(request);
      if (!result.accepted || result.snapshot === snapshot) return false;
      if (owner.history) retained.delete(owner.history);
      const next = result.snapshot;
      if (
        !samePatchedSource(next.source, old, at, original.length, value) &&
        !(project && reconcileGap(old, next.source, at, original.length, value, before, after))
      )
        return installSource(
          next,
          compileScientex(next.source, 0, next.setupSource),
          result.inverseEdit,
          action,
        );
      step.inverse = localInverse(result.inverseEdit);
      if (step.inverse && after.items.some((item) => !item.source))
        rememberBlanks(after.items, step.inverse, at, patch.start, owner.read?.());
      snapshot = next;
      change(old, patch);
      if (before.items.length === 1 && after.items.length === 1) {
        blocks[i] = after.items[0]!;
        shift(i, next.source.length - old.length);
      } else {
        if (removedGap || restoredGap) {
          const prev = blocks[i - 1];
          if (prev) prev.gap = prev.gap.slice(0, prev.gap.length - restoredGap.length) + removedGap;
          else first += removedGap.length - restoredGap.length;
        }
        blocks.splice(i, before.items.length, ...after.items);
        index();
      }
      revision++;
    } finally {
      writing = false;
    }
    if (action === "edit") record(step, group);
    else {
      lastChange = action;
      lastDelta = inverseDeltas.get(step) ?? lastDelta;
      rememberInverse(step);
      (forward ? redo : undo).pop();
      (forward ? undo : redo).push(step);
    }
    return publishEdit(after.point, step.at, before.items, after.items, action !== "edit");
  }
  // Typing in the title changes its declaration, which can be in the preamble. Here the
  // declared text stands for the block that prints it, so a field keeps its usual checks.
  function typed(index: number): Entry | undefined {
    const entry = blocks[index];
    return entry?.title ? { ...entry, source: entry.title.value } : entry;
  }
  function titleStart({ owner, from }: NonNullable<Entry["title"]>) {
    return owner === undefined
      ? from
      : start(blocks.findIndex(({ block }) => block.id === owner)) + from;
  }
  function fieldStart(index: number) {
    const title = blocks[index]!.title;
    return title ? titleStart(title) : sourceStart(index);
  }
  function commitTitle(step: Step, range: FieldEdit, group?: object): boolean {
    const title = step.before.items[0]!.title!;
    const at = titleStart(title);
    if (stale || !snapshot.source.startsWith(title.value, at)) return false;
    const splice = (source: string, from: number) =>
      source.slice(0, from + range.from) + range.text + source.slice(from + range.to);
    // The whole title must still be one this page can print and edit.
    const readable = (setup: string, list: readonly Entry["block"][]) =>
      plainTitle(setup, list, !!profile.ruledTitle)?.edit?.value === splice(title.value, 0);
    if (title.owner === undefined) {
      const patch = latexOwnedSourcePatch(
        snapshot.source,
        at + range.from,
        at + range.to,
        range.text,
        undefined,
        range.tail,
      );
      return (
        !!patch &&
        readable(
          splice(preamble, title.from),
          blocks.map(({ block }) => block),
        ) &&
        writeSource({ source: snapshot.source, patches: [patch] }, "edit", {
          typing: { point: step.after.point, group },
        })
      );
    }
    const index = blocks.findIndex(({ block }) => block.id === title.owner);
    const block = blocks[index]!;
    const from = title.from + range.from;
    const to = title.from + range.to;
    const next = compile(
      { ...block, title: undefined },
      splice(block.source, title.from),
      needsWrapper(block),
    );
    // The declaration can also stand for the authors after it, which it cannot read alone.
    const { kind, frontMatter } = block.block.node.attrs ?? {};
    if (next && frontMatter) {
      const { node } = next.block;
      const attrs = { ...node.attrs, kind, frontMatter };
      next.block = { ...next.block, node: { ...node, attrs } };
    }
    return (
      !!next &&
      readable(
        preamble,
        blocks.map((entry) => (entry === block ? next : entry).block),
      ) &&
      commit(
        {
          at: index,
          ...(from < to && range.text
            ? { fieldRange: { from, beforeEnd: to, afterEnd: from + range.text.length } }
            : {}),
          before: { items: [block], point: step.before.point },
          after: { items: [next], point: step.after.point },
        },
        { ...range, from, to },
        group,
      )
    );
  }
  // A selection inside the title can cross a line break or a style, never a note or a
  // command that only shows its printed form.
  function replaceInTitle(from: InkPoint, to: InkPoint, text: string) {
    const current = typed(from.block);
    const first = current?.view.fields[from.field];
    const last = current?.view.fields[to.field];
    if (
      !current?.title ||
      from.block !== to.block ||
      !first ||
      !last ||
      first.math !== last.math ||
      /[\r\n]/u.test(text) ||
      ![from.caret, to.caret].every(Number.isInteger) ||
      from.caret < 0 ||
      from.caret > first.text.length ||
      to.caret < 0 ||
      to.caret > last.text.length
    )
      return false;
    const a = current.ranges[from.field]! + from.caret;
    const z = current.ranges[to.field]! + to.caret;
    const removed = current.source.slice(a, z);
    if (
      a > z ||
      !isBalancedLatexSlice(removed) ||
      (from.field !== to.field && (first.math || /\\[A-Za-z]|[%$]/u.test(removed)))
    )
      return false;
    const source = first.math ? text : escapeText(text);
    if (first.math && unsafe.test(text)) return false;
    const next = compile(current, current.source.slice(0, a) + source + current.source.slice(z));
    const caret = a + source.length;
    const field = next?.ranges.findLastIndex(
      (offset, k) => offset <= caret && caret <= offset + next.view.fields[k]!.text.length,
    );
    if (!next || field === undefined || field < 0) return false;
    return commit(
      {
        at: from.block,
        before: { items: [current], point: from },
        after: {
          items: [next],
          point: { block: from.block, field, caret: caret - next.ranges[field]! },
        },
      },
      { from: a, to: z, text: source },
    );
  }
  function pointAtSource(offset: number): InkPoint {
    let best = { block: 0, field: 0, caret: 0 };
    let distance = Infinity;
    for (const [i, entry] of blocks.entries()) {
      if (!entry.view.fields.length) continue;
      if (entry.title) {
        const at = offset - titleStart(entry.title);
        if (at >= 0 && at <= entry.title.value.length) return sourcePoint(entry, i, at);
        continue;
      }
      const local = offset - start(i);
      const delta = Math.max(-local, local - entry.source.length, 0);
      if (delta < distance) {
        best = sourcePoint(entry, i, local);
        distance = delta;
      }
      if (local < 0 || distance === 0) break;
    }
    return best;
  }

  // A structural step can change the first body offset, all source ranges,
  // generated calls, setup, counters and paragraph separators at once.
  // Rebuild from the actual accepted snapshot, never from guessed offsets.
  function replayStep(inverse: LatexSourceEdit, into: readonly HistoryStep[]) {
    const adjacent = into.at(-1);
    // Only the side bordering a local edit must retain the exact Entry
    // references checked by write(). Consecutive whole-source edits only
    // need the owner's inverse, even for thousands of blocks.
    const reverse: StructuralStep = { replay: inverse };
    if (adjacent && !("replay" in adjacent)) reverse.resume = { first, blocks: blocks.slice() };
    if (owner.history) retained.delete(owner.history);
    return reverse;
  }
  function recordReplay(inverse: LatexSourceEdit, action: "edit" | "undo" | "redo") {
    if (action !== "edit") (action === "undo" ? undo : redo).pop();
    const into = action === "undo" ? redo : undo;
    const reverse = replayStep(inverse, into);
    if (into.length >= 500) into.shift();
    into.push(reverse);
    return reverse;
  }
  // Words in the title's preamble declaration move the body without changing it. Anything
  // else in the accepted source, or in the layout read from it, needs the full projection.
  function installTitle(
    next: LatexEditorSourceSnapshot,
    { start, removed, inserted }: Delta,
    inverse: LatexSourceEdit,
    action: "edit" | "undo" | "redo",
    step?: StructuralStep,
    typing?: { point: InkPoint; group: object | undefined },
  ) {
    const title = context.title?.edit;
    const print = blocks.findIndex((entry) => entry.title);
    const end = start + removed.length;
    if (
      !title ||
      title.owner !== undefined ||
      print < 0 ||
      start < title.from ||
      end > title.from + title.value.length ||
      // The step before this one may need the entries it was made with.
      (step?.resume &&
        (step.resume.blocks.length !== blocks.length ||
          step.resume.blocks.some((entry, i) => entry !== blocks[i])))
    )
      return false;
    const splice = (source: string, from = 0) =>
      source.slice(0, start - from) + inserted + source.slice(end - from);
    const layout = projectionLayout(next);
    const settings = (value: Omit<typeof layout, "preamble">) =>
      JSON.stringify([value.profile, value.page, value.supportedLayout, value.running]);
    if (
      next.source !== splice(snapshot.source) ||
      layout.preamble !== splice(preamble) ||
      settings(layout) !==
        settings({ profile, fontScales, page, supportedLayout, running, graphicsPaths }) ||
      plainTitle(
        layout.preamble,
        blocks.map(({ block }) => block),
        !!profile.ruledTitle,
      )?.edit?.value !== splice(title.value, title.from)
    )
      return false;
    lastDelta = { start, removed, inserted };
    lastChange = action;
    if (action === "edit") record(replayStep(inverse, undo), typing?.group);
    else rememberInverse(recordReplay(inverse, action));
    const delta = inserted.length - removed.length;
    preamble = layout.preamble;
    bodyStart += delta;
    first += delta;
    snapshot = next;
    revision++;
    context = readContext(
      blocks.map((b) => b.block),
      next.source,
      context.setup,
    );
    const { block, gap } = blocks[print]!;
    Object.assign(blocks[print]!, describe(block, gap, context));
    return publish(typing?.point ?? pointAtSource(start + inserted.length), 0, blocks.length, [
      print,
    ]);
  }
  function installSource(
    next: LatexEditorSourceSnapshot,
    nextDoc: LatexVisualDocument,
    inverse: LatexSourceEdit,
    action: "edit" | "undo" | "redo",
    step?: StructuralStep,
    caretTail = step?.caretTail,
  ) {
    if (action === "edit") redo.length = 0;
    const reverse = recordReplay(inverse, action);
    if (caretTail !== undefined) reverse.caretTail = caretTail;
    const exact = step && ("start" in step.replay ? step.replay : inverseDeltas.get(step));
    if (
      exact &&
      samePatchedSource(
        next.source,
        snapshot.source,
        exact.start,
        exact.removed.length,
        exact.inserted,
      )
    )
      lastDelta = exact;
    else {
      const patch = latexOwnedSourcePatch(snapshot.source, 0, snapshot.source.length, next.source);
      if (patch) change(snapshot.source, patch);
      else lastDelta = undefined;
    }
    rememberInverse(reverse);
    lastChange = action;
    doc = nextDoc;
    snapshot = next;
    ({ preamble, profile, fontScales, page, supportedLayout, running, graphicsPaths } =
      projectionLayout(next));
    Object.assign(paper, { page: page ?? undefined });
    bodyStart = documentStart(doc.source);
    projected = projectBlocks();
    const prior = step?.resume;
    context = readContext(
      prior ? prior.blocks.map((b) => b.block) : projected,
      next.source,
      doc.setup && withBodyMathNames(doc.setup, next.source, next.setupSource),
    );
    first = prior?.first ?? projected[0]?.from ?? 0;
    blocks.length = 0;
    for (const item of prior?.blocks ?? describeDocument()) blocks.push(item);
    if (prior) {
      // Bibliography data can arrive asynchronously while this side of
      // the transaction was detached. Refresh views without losing identity.
      for (const [i, item] of blocks.entries())
        Object.assign(
          item,
          describe(
            item.block,
            item.gap,
            context,
            i ? blocks[i - 1]!.gap : next.source.slice(bodyStart, first),
          ),
        );
    }
    index();
    revision++;
    const at =
      caretTail !== undefined
        ? next.source.length - caretTail
        : lastDelta
          ? lastDelta.start + lastDelta.inserted.length
          : first;
    return publish(pointAtSource(at), 0, blocks.length);
  }

  function writeSource(
    edit: LatexSourceEdit,
    action: "edit" | "undo" | "redo",
    {
      step,
      typing,
      caretTail,
      acceptsProjection,
    }: {
      step?: StructuralStep;
      typing?: { point: InkPoint; group: object | undefined };
      caretTail?: number | undefined;
      acceptsProjection?: LatexVisualEditRequest["acceptsProjection"];
    } = {},
  ) {
    if (stale || writing || edit.source !== snapshot.source) return false;
    const project = owner.read?.();
    if (owner.read && project?.editorSnapshot !== snapshot) return false;
    const expectedTarget = structuralTarget(project, edit);
    writing = true;
    try {
      const result = owner.write({
        snapshot,
        edit,
        ...(expectedTarget ? { expectedTarget } : {}),
        ...(acceptsProjection ? { acceptsProjection } : {}),
      });
      if (!result.accepted) return false;
      const next = result.snapshot;
      // A normalized edit can resolve to an empty physical plan. It has no
      // inverse and must leave the current history cursor untouched.
      if (next === snapshot) return action === "edit";
      const [patch] = edit.patches;
      const exact = step
        ? "start" in step.replay
          ? step.replay
          : inverseDeltas.get(step)
        : typing &&
          patch && {
            start: patch.start,
            removed: snapshot.source.slice(patch.start, patch.end),
            inserted: patch.replacement,
          };
      if (exact && installTitle(next, exact, result.inverseEdit, action, step, typing)) return true;
      return installSource(
        next,
        compileScientex(next.source, 0, next.setupSource),
        result.inverseEdit,
        action,
        step,
        caretTail,
      );
    } finally {
      writing = false;
    }
  }

  function publish(
    point: InkPoint,
    changedAt: number,
    changedCount: number,
    dirty?: readonly number[],
  ) {
    for (const notify of observers) notify({ ...point }, changedAt, changedCount, dirty);
    return true;
  }
  function publishEdit(
    point: InkPoint,
    at: number,
    before: readonly Entry[],
    after: readonly Entry[],
    replay = false,
  ) {
    const derived = refreshContextIfStructural(before, after);
    // A history entry can miss a bibliography update while detached.
    // Restore its source with the current labels.
    if (replay) {
      after.forEach((entry, i) => {
        if (entry.view.referenceList || mayCite(entry.source)) refreshEntry(at + i);
      });
    }
    if (!derived) return publish(point, at, after.length);
    // The entry list has already been spliced. Only stable indexes can be
    // sent individually, including the literal edit as well as derived views.
    if (before.length === after.length && derived.length + after.length <= 64) {
      const dirty = new Set(derived);
      for (let i = 0; i < after.length; i++) dirty.add(at + i);
      const indices = [...dirty].sort((a, b) => a - b);
      return publish(point, 0, blocks.length, indices);
    }
    // Indices in derived already refer to the spliced document. Report
    // them separately so a distant reference cannot invalidate every row.
    if (before.length !== after.length && after.length <= 64)
      return publish(point, at, after.length, derived);
    return publish(point, 0, blocks.length);
  }
  function refreshEntry(j: number) {
    const entry = blocks[j]!;
    // Retained history checks entry identity. Refresh ranges and ownership along with the view.
    Object.assign(
      entry,
      describe(
        entry.block,
        entry.gap,
        context,
        j ? blocks[j - 1]!.gap : snapshot.source.slice(bodyStart, first),
      ),
    );
  }
  function refreshContextIfStructural(
    before: readonly Entry[],
    after: readonly Entry[],
    bibliographyChanged = false,
  ) {
    // Moving an equation by typing in the surrounding text only changes
    // where its tags attach. Keep positions current across successive edits
    // on opposite sides of the display, including undo and redo.
    if (!bibliographyChanged && before.length === 1 && after.length === 1) {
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
        context.displayTags.set(id, tags.after(next.source));
        return false;
      }
    }
    // A single equation contributes one counter and its label. Editing
    // its expression leaves both intact. Keep multiline displays on the
    // full path since row breaks and numbering directives affect counters.
    if (
      !bibliographyChanged &&
      before.length === after.length &&
      before.every((entry, j) => {
        const next = after[j]!;
        if (entry === next) return true;
        const { node, id } = entry.block;
        if (next.block.id !== id || node.type !== next.block.node.type) return false;
        if (node.type === "latexDisplayMath") {
          const sensitive = (source: string) =>
            context.tracksEquationReferences ||
            mayCite(source) ||
            /\\(?:footnote|mathtoolsset|tag|nonumber|notag|(?:set|addto|step|refstep)counter)\b/u.test(
              source,
            );
          if (sensitive(entry.source) || sensitive(next.source)) return false;
          const equation = /^\s*\\begin\{equation\}/u;
          if (equation.test(entry.source) && equation.test(next.source)) {
            const label = /\\label\{([^{}\\%\s]+)\}/u;
            return label.exec(entry.source)?.[1] === label.exec(next.source)?.[1];
          }
          return !/\\begin\{/u.test(entry.source) && !/\\begin\{/u.test(next.source);
        }
        if (node.attrs?.kind === "table" && next.block.node.attrs?.kind === "table") {
          const nested = /\\(?:label|begin\{(?!tabular\*?\}))/u;
          return !nested.test(entry.source) && !nested.test(next.source);
        }
        return false;
      })
    )
      return false;
    // A local prose edit can leave every citation in place. Keep the existing
    // index in that case, without bypassing any other structural checks.
    const checkCitations =
      bibliography &&
      !(
        before.length === after.length &&
        before.every((entry, j) => {
          const next = after[j]!;
          return (
            entry === next ||
            (entry.block.node.type === "paragraph" &&
              next.block.node.type === "paragraph" &&
              entry.block.id === next.block.id &&
              sameCitations(entry.source, next.source))
          );
        })
      );
    const contributes = ({ block: { node, source } }: Entry) =>
      (checkCitations && mayCite(source)) ||
      (context.tracksEquationReferences && source.includes("\\")) ||
      source.includes("\\mathtoolsset") ||
      node.type === "heading" ||
      node.type === "latexScientific" ||
      node.attrs?.kind === "figure" ||
      node.attrs?.kind === "figureLayout" ||
      node.attrs?.kind === "table" ||
      node.attrs?.kind === "bibliography" ||
      node.type === "latexRawBlock" ||
      node.type === "latexDisplayMath" ||
      node.type === "latexRichPreview" ||
      /\\(?:begin\{(?:table|longtable)|footnote|clearpage|newpage|(?:set|addto|step|refstep)counter)\b/u.test(
        source,
      ) ||
      (source.includes("\\") && numbersDisplays(source, context.displayShorthands));
    if (
      !bibliographyChanged &&
      !before.some(contributes) &&
      !after.some(contributes) &&
      !(
        before.length !== after.length &&
        (context.destinations.size || context.headingSuccessors.size || context.bibliography)
      )
    )
      return false;

    const previous = context;
    context = readContext(
      blocks.map((b) => b.block),
      snapshot.source,
      previous.setup,
    );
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
    const countersChanged =
      bibliographyChanged ||
      previous.bibliography?.block !== context.bibliography?.block ||
      previous.headings.size !== context.headings.size ||
      previous.labelTypes.size !== context.labelTypes.size ||
      Array.from(previous.labelTypes).some(([key, type]) => context.labelTypes.get(key) !== type) ||
      Array.from(previous.destinations).some(
        ([key, index]) => context.destinations.get(key) !== index,
      ) ||
      JSON.stringify(previous.labelsList) !== JSON.stringify(context.labelsList) ||
      previous.citations.size !== context.citations.size ||
      Array.from(previous.citations).some(
        ([key, value]) => context.citations.get(key)?.label !== value.label,
      );
    const changed: number[] = [];
    for (let j = 0; j < blocks.length; j++) {
      const entry = blocks[j]!;
      const { id } = entry.block;
      const view = entry.view;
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
        !(
          countersChanged &&
          (view.referenceList ||
            mayCite(entry.source) ||
            /\\(?:ref|[cC]ref|autoref|eqref|refeq|pageref|subref)\b/u.test(entry.source))
        ) &&
        !(view.heading && view.heading.number !== (context.headings.get(id) ?? "")) &&
        view.statement?.label === context.statements.get(id)?.label &&
        previous.figureNumbers.get(id) === context.figureNumbers.get(id) &&
        previous.noteStarts.get(id) === context.noteStarts.get(id) &&
        previous.pageLeads.has(id) === context.pageLeads.has(id) &&
        previous.headingSuccessors.get(id) === context.headingSuccessors.get(id) &&
        previous.tableNumbers.get(id) === context.tableNumbers.get(id) &&
        sameDisplayTags(previous.displayTags.get(id), context.displayTags.get(id)) &&
        previous.algorithmNumbers.get(id) === context.algorithmNumbers.get(id) &&
        previous.slideNumbers.get(id) === context.slideNumbers.get(id)
      )
        continue;
      refreshEntry(j);
      changed.push(j);
    }
    return changed.length ? changed : false;
  }
  // Unlike a heading, ordinary text needs a blank line to terminate a
  // paragraph. Count only separators that will survive writing to the file.
  function missingSeparator(gap: string, newline: string) {
    const space = withoutVisualComments(gap);
    if (/\n[ \t]*\r?\n/u.test(space)) return "";
    return space.includes("\n") ? newline : newline.repeat(2);
  }
  function paragraphSuffix(i: number, newline: string) {
    if (!blocks[i + 1]) return "";
    const { source, gap } = blocks[i]!;
    if (owner.read && gap.startsWith("\n")) {
      const from = start(i) + source.length;
      // An unterminated include gets a synthetic LF. Writing a real LF
      // replaces it rather than adding to it.
      const line = owner
        .read()
        ?.map({ snapshotId: snapshot.id, assembled: { from, to: from + 1 } });
      if (!line) return missingSeparator(gap.slice(1), newline);
    }
    return missingSeparator(gap, newline);
  }
  function commit(step: Step, range?: FieldEdit, group?: object): boolean {
    const [subject] = step.before.items;
    if (subject?.title && subject !== blocks[step.at])
      return !!range && commitTitle(step, range, group);
    if (splitsFrontMatter(step.before.items, step.after.items)) return false;
    if (
      subject?.view.heading &&
      step.before.items.length === 1 &&
      step.after.items.length === 1 &&
      step.after.items[0]!.block.node.type === "paragraph"
    ) {
      const i = step.at;
      const newline = edit.lineEnd(i);
      const prev = blocks[i - 1];
      const prefix =
        prev?.block.node.type === "paragraph" ? missingSeparator(prev.gap, newline) : "";
      const suffix = paragraphSuffix(i, newline);
      if (prefix || suffix) {
        // Reparse both neighbours when removing the command that separated
        // them. Never consume whitespace belonging to another file.
        if (macroOrigins.has(subject.block) || blocks[i] !== subject) return false;
        const from = start(i);
        const replacement = prefix + step.after.items[0]!.source + suffix;
        const patch = latexOwnedSourcePatch(
          snapshot.source,
          from,
          from + subject.source.length,
          replacement,
        );
        return !!patch && writeSource({ source: snapshot.source, patches: [patch] }, "edit");
      }
    }
    if (step.selection && owner.projectSelection && owner.read) {
      const project = owner.read();
      if (project?.editorSnapshot !== snapshot) return false;
      const at = start(step.at);
      const before = step.before.items;
      const last = step.at + before.length - 1;
      const end = start(last) + before.at(-1)!.source.length;
      if (at < end && !project.map({ snapshotId: snapshot.id, assembled: { from: at, to: end } })) {
        // A parent can open the table that owns a row in another file.
        // A verified literal field in that row is still a local write.
        if (
          range &&
          step.fieldRange &&
          project.map({
            snapshotId: snapshot.id,
            assembled: { from: at + range.from, to: at + range.to },
          })
        )
          return write(step, "edit", range, group);
        // An include can add a separator, or consume one when the file becomes
        // empty. Rebuild from the accepted source and keep the host's physical
        // inverses, never a diff of the flattened text.
        const { prefix, suffix } = step.selection;
        const original = joined(before);
        const value = joined(step.after.items);
        if (
          !before.every(
            (item, j) => blocks[step.at + j] === item && !macroOrigins.has(item.block),
          ) ||
          at < 0 ||
          end > snapshot.source.length ||
          snapshot.source.slice(at, end) !== original ||
          prefix + suffix >= original.length ||
          prefix + suffix > value.length ||
          !value.startsWith(original.slice(0, prefix)) ||
          !value.endsWith(original.slice(original.length - suffix)) ||
          value === original
        )
          return false;
        const startOffset = at + prefix;
        const endOffset = end - suffix;
        const patch = {
          start: startOffset,
          end: endOffset,
          expected: snapshot.source.slice(startOffset, endOffset),
          replacement: value.slice(prefix, value.length - suffix),
        };
        const mapped = project.map({
          snapshotId: snapshot.id,
          assembled: { from: startOffset, to: endOffset },
        });
        return writeSource(
          {
            source: snapshot.source,
            patches: [patch],
            ...(!mapped ? { projectSelection: true } : {}),
          },
          "edit",
        );
      }
    }
    return write(step, "edit", range, group);
  }
  function compile(
    current: Entry,
    value: string,
    literal = false,
    gap = current.gap,
    allowTypeChange = false,
    typed?: readonly SourceRange[],
  ) {
    if (current.title) {
      if (
        value.length > editableFragmentLimit ||
        latexSourceArgument(`{${value}}`, 0)?.value !== value
      )
        return null;
      const title = { ...context.title!, edit: { ...current.title, value } };
      const next = describe(current.block, gap, { ...context, title });
      return next.title ? { ...next, source: value } : null;
    }
    // Replacing a field can recompile a much larger block. Projection checks
    // the total size, and the per-edit limit bounds growth in a single step.
    if (value.length - current.source.length > editableFragmentLimit) return null;
    if (!typed && hasTypedSpaces(current.block)) {
      const patch = latexOwnedSourcePatch(current.source, 0, current.source.length, value);
      typed = typedRangesAfter(current.block, {
        from: patch?.start ?? 0,
        to: patch?.end ?? 0,
        length: patch?.replacement.length ?? 0,
      });
    }
    if (literal) {
      const block = { ...current.block, source: value };
      if (typed) rememberTyped(block, typed);
      return describe(block, gap, context);
    }
    const fragment = compileScientex(value, 0, doc.setup ?? value);
    const [block, extra] = fragment.blocks;
    if (
      !block ||
      extra ||
      (!allowTypeChange &&
        block.node.type !== current.block.node.type &&
        !(
          current.view.list &&
          (block.node.type === "bulletList" ||
            block.node.type === "orderedList" ||
            block.node.attrs?.sourceMeta?.partialList)
        )) ||
      (block.source !== value &&
        (block.node.type !== "paragraph" || block.source.trim() !== value.trim()))
    )
      return null;
    const updated = {
      ...block,
      id: current.block.id,
      source: value,
      ...(current.block.listAccess && block.listAccess !== "source"
        ? { listAccess: current.block.listAccess }
        : {}),
    };
    if (typed) rememberTyped(updated, typed);
    const next = describe(updated, gap, context);
    return next.view.tree || next.view.pageBreak ? next : null;
  }
  function compileFresh(value: string, gap: string, idSuffix: string) {
    if (value.length > editableFragmentLimit) return null;
    const fragment = compileScientex(value, 0, doc.setup ?? value);
    const [block, extra] = fragment.blocks;
    if (!block || extra) return null;
    const next = describe(
      { ...block, id: block.id + "-" + revision + "-" + idSuffix, source: value },
      gap,
      context,
    );
    return next.view.tree || next.view.pageBreak ? next : null;
  }
  function insertBlocksAt(
    i: number,
    p: InkPoint,
    inserted: Entry[],
    focusBlockOffset: number,
    focusField = 0,
  ) {
    const current = blocks[i]!;
    const replaceEmpty = plain(current) && !current.source.trim();
    if (replaceEmpty) {
      const last = inserted.at(-1)!;
      if (last.gap !== current.gap) inserted[inserted.length - 1] = { ...last, gap: current.gap };
      return commit({
        at: i,
        before: { point: { ...p }, items: [current] },
        after: {
          items: inserted,
          point: { block: i + focusBlockOffset, field: focusField, caret: 0 },
        },
      });
    }
    const newline = edit.lineEnd(i);
    const kept: Entry = { ...current, gap: newline.repeat(2) };
    const last = inserted.at(-1)!;
    // A heading ends a paragraph by itself. Text typed on the new line
    // needs an empty line of its own before the following paragraph.
    const trailing = current.view.heading && !last.source ? paragraphSuffix(i, newline) : "";
    const gap = trailing + current.gap;
    if (last.gap !== gap) inserted[inserted.length - 1] = { ...last, gap };
    return commit({
      at: i,
      before: { point: { ...p }, items: [current] },
      after: {
        items: [kept, ...inserted],
        trailing,
        point: { block: i + 1 + focusBlockOffset, field: focusField, caret: 0 },
      },
    });
  }

  // These callbacks outlive individual edits. Read the current revision and source at call time.
  const edit: EditContext = {
    blocks,
    get doc() {
      return doc;
    },
    lineEnd(i) {
      return edit.normalizeInsertion(i, eol);
    },
    normalizeInsertion(i, text) {
      if (!owner.read || !text.includes("\r\n")) return text;
      return normalizeLocalInsertion(owner.read(), blocks[i]!, start(i), text);
    },
    owner,
    start,
    compile,
    compileFresh,
    commit,
    insertBlocksAt,
    // Opaque blocks depend on surrounding TeX definitions. Compiling the
    // halves in isolation can give a different view after reopening.
    joinRawProse(index) {
      const left = blocks[index]!,
        right = blocks[index + 1]!;
      for (const entry of [left, right]) {
        if (
          macroOrigins.has(entry.block) ||
          loopOffsets.has(entry.block) ||
          !isBalancedLatexSlice(entry.source) ||
          /(^|[^\\])(?:\\\\)*%/u.test(entry.source)
        )
          return false;
      }
      const at = start(index);
      if (
        !snapshot.source.startsWith(left.source + left.gap + right.source, at) ||
        !left.source.endsWith(left.view.fields.at(-1)!.text) ||
        !right.source.startsWith(right.view.fields[0]!.text)
      )
        return false;
      const startOffset = at + left.source.length;
      const end = startOffset + left.gap.length;
      // The gap and both adjacent characters must belong to a single file.
      if (
        owner.read &&
        !owner
          .read()
          ?.map({ snapshotId: snapshot.id, assembled: { from: startOffset - 1, to: end + 1 } })
      )
        return false;
      return writeSource(
        {
          source: snapshot.source,
          patches: [{ start: startOffset, end, expected: left.gap, replacement: "" }],
        },
        "edit",
      );
    },
    splitRawProse(point) {
      const entry = blocks[point.block]!;
      if (macroOrigins.has(entry.block) || loopOffsets.has(entry.block)) return false;
      const offset = pointByteOffset(entry, point.field, point.caret);
      if (
        offset === null ||
        !entry.source.startsWith(entry.view.fields[point.field]!.text, offset - point.caret) ||
        !isBalancedLatexSlice(entry.source.slice(0, offset)) ||
        !isBalancedLatexSlice(entry.source.slice(offset))
      )
        return false;
      const at = start(point.block);
      if (!snapshot.source.startsWith(entry.source, at)) return false;
      const pos = at + offset;
      const target = owner
        .read?.()
        ?.map({ snapshotId: snapshot.id, assembled: { from: pos, to: pos } });
      if (owner.read && !target) return false;
      const replacement = target?.physical.normalizeInsertion?.(eol + eol) ?? eol + eol;
      return writeSource(
        {
          source: snapshot.source,
          patches: [{ start: pos, end: pos, expected: "", replacement }],
        },
        "edit",
      );
    },
    get revision() {
      return revision;
    },
    get stale() {
      return stale;
    },
    get snapshot() {
      return snapshot;
    },
    get context() {
      return context;
    },
  };
  const { actions, transform } = createActions(edit);
  const command = createCommand(edit, transform);
  const {
    selectionSteps,
    selectionBounds,
    selection,
    clipboard,
    replaceCells,
    replaceSelection,
    paste,
    selectedRange: selectedBlockRange,
  } = createClipboard(edit, literalEdit);

  function literalEdit(entry: Entry, from: InkPoint, to: InkPoint, text: string, group?: object) {
    if (from.block !== to.block || from.field !== to.field || entry.view.listing) return;
    const field = entry.view.fields[from.field];
    if (!field) return;
    const value = field.text.slice(0, from.caret) + text + field.text.slice(to.caret);
    if (
      !value &&
      !field.address &&
      !entry.view.slide &&
      !entry.textArgumentRanges?.has(entry.ranges[from.field]!)
    )
      return;
    const point = { ...from, caret: from.caret + text.length };
    const changed = prepareField(entry, point, value, !text);
    if (!changed) return;
    const { next } = changed;
    point.caret = Math.min(
      next.view.fields[point.field]!.text.length,
      Math.max(0, point.caret - (changed.leading ?? 0)),
    );
    const offset = entry.ranges[from.field]!;
    return commitField(entry, from, point, value, changed, field.math ? undefined : group, {
      prefix: offset + from.caret,
      suffix: entry.source.length - offset - to.caret,
    });
  }

  // Typing, pasting and deleting within a field have identical ownership and
  // history rules. Retain the original selection if it crosses file boundaries.
  function commitField(
    current: Entry,
    before: InkPoint,
    after: InkPoint,
    text: string,
    changed: NonNullable<ReturnType<typeof prepareField>>,
    group?: object,
    selection?: Step["selection"],
  ) {
    const { from, to, next, replacement } = changed;
    return commit(
      {
        at: before.block,
        ...(from < to && replacement.length
          ? { fieldRange: { from, beforeEnd: to, afterEnd: from + replacement.length } }
          : {}),
        ...(selection && { selection }),
        before: { point: before, items: [current] },
        after: { point: after, items: [next] },
      },
      {
        from,
        to,
        text: replacement,
        tail: group && replacement === text ? text.length - after.caret : undefined,
      },
      group,
    );
  }
  const touchesTitle = (from: InkPoint, to: InkPoint) =>
    !!blocks[from.block]?.title || !!blocks[to.block]?.title;
  function selectedRange(selected: Parameters<typeof selectedBlockRange>[0]) {
    return touchesTitle(selected.from, selected.to) ? null : selectedBlockRange(selected);
  }
  // Raw fallbacks and document-level columns can lose their enclosing
  // structure when compiled alone. Reproject literal edits in that context.
  function needsWrapper(current: Entry) {
    return (
      // Partial lists have source ranges for every item. Re-read those
      // ranges when an edit shifts a later item, just as for a complete list.
      (current.block.node.type === "latexRawBlock" && !current.view.list) ||
      current.block.node.attrs?.layout?.kind === "sourceColumns"
    );
  }
  function changeField(
    current: Entry,
    k: number,
    text: string,
    mode: "external" | "typing" | "deletion" | "emptyMath" = "external",
  ) {
    const editing = mode !== "external";
    const field = current.view.fields[k]!;
    if (editing && current.placeholderReplace && field.text === "") {
      const pr = current.placeholderReplace;
      const isPar = current.source.trim() === "\\par";
      const leadNl =
        !isPar && current.source[pr.from] === "\n"
          ? "\n"
          : !isPar && current.source.slice(pr.from, pr.from + 2) === "\r\n"
            ? "\r\n"
            : "";
      const trailNl = isPar ? "" : (/\r?\n$/u.exec(current.source.slice(0, pr.to))?.[0] ?? "");
      const replacement = `${leadNl}${text}${trailNl}`;
      const value = current.source.slice(0, pr.from) + replacement + current.source.slice(pr.to);
      const next = compile(current, value, false, current.gap, true);
      if (!next || !next.view.fields.some((f) => f.text === text)) return null;
      return { from: pr.from, to: pr.to, next, replacement };
    }
    const from = current.ranges[k]!,
      to = from + field.text.length;
    const before = current.source.slice(0, from);
    // Typing a second character in the base of T_n must keep both
    // characters under the same script. Never regroup an external source edit.
    const group =
      editing && !!current.singleTokenRanges?.has(from) && latexNeedsTokenGroup(before, text);
    const separate =
      editing &&
      (field.cell || field.cellBoundary) &&
      field.math &&
      !field.text &&
      /^[A-Za-z]/u.test(text) &&
      latexNeedsCommandSeparator(before, text);
    // Deleting the last character of inline math must never turn $x$ into
    // the display opener $$. Keep a real, editable empty group in its place.
    const emptyInline =
      editing &&
      !text &&
      field.math &&
      ((current.source[from - 1] === "$" && current.source[to] === "$") ||
        (current.source.slice(from - 2, from) === "\\(" &&
          current.source.slice(to, to + 2) === "\\)"));
    const prose = editing && !field.math && !current.view.listing;
    const after = current.source.slice(to);
    const optionalArgument = prose && latexNeedsArgumentSeparator(before, text, after);
    const braces = group || separate || emptyInline || mode === "emptyMath";
    // Keep the separator before the run. A closing brace after the caret
    // would make the next inserted character non-contiguous in history.
    // A word typed straight after `\item` would lengthen the command.
    const afterWord = prose && /^[A-Za-z@]/u.test(text) && latexNeedsCommandSeparator(before, text);
    const prefix = braces ? "{" : optionalArgument ? "{}" : afterWord ? " " : "";
    const replacement = prefix + text + (braces ? "}" : "");
    const value = before + replacement + after;
    const cell = current.owners[k];
    if (
      cell &&
      numericCellRefuses(
        current.block.node.attrs?.sourceMeta?.columnKinds ?? undefined,
        cell.column,
        current.source,
        cell.loc,
        value.slice(cell.loc.from, cell.loc.to + replacement.length - field.text.length),
      )
    )
      return null;
    const keepSpace = mode === "typing" && text !== text.trim();
    const typed =
      keepSpace || hasTypedSpaces(current.block)
        ? typedRangesAfter(current.block, { from, to, length: replacement.length })
        : undefined;
    // Cutting the first or last word of a cell leaves padding, handled below.
    if (typed && keepSpace) {
      const start = from + prefix.length;
      typed.push({ from: start, to: start + text.length });
    }
    const next = compile(
      current,
      value,
      plain(current) || needsWrapper(current),
      current.gap,
      // Adding text after a lone braced group makes it part of a paragraph.
      // Re-read the new shape, then verify every surviving field below.
      current.block.node.attrs?.layout?.kind === "contentGroup",
      typed,
    );
    if (!next) return null;
    const dest = next.view.fields[k];
    const exit = next.view.fields[k + 1];
    const addedExit =
      emptyInline &&
      cell &&
      next.view.fields.length === current.view.fields.length + 1 &&
      exit?.text === "" &&
      !exit.math &&
      exit.cell?.row === cell.row &&
      exit.cell.column === cell.column;
    // Whitespace between & separators belongs to the table when the cell
    // is empty. Re-parsing can move its zero-width insertion point.
    const blankCell =
      cell &&
      !text &&
      !field.math &&
      dest?.cell?.row === cell.row &&
      dest.cell.column === cell.column &&
      !current.source.slice(cell.loc.from, from).trim() &&
      !current.source.slice(to, cell.loc.to).trim();
    // Removing the first or last word can expose cell padding. Keep every
    // source byte outside the selection, accounting for the parser moving
    // the editable range past that padding. This never trims typed spaces.
    const padded =
      mode === "deletion" &&
      cell &&
      !field.math &&
      text.trim() &&
      dest?.text === text.trim() &&
      !current.source.slice(cell.loc.from, from).trim() &&
      !current.source.slice(to, cell.loc.to).trim();
    // Clearing the last word in a frame can move the empty body's
    // insertion point across indentation, never across a command or brace.
    const emptyBodyAt = next.ranges[k];
    const blankSlide =
      current.view.slide &&
      next.view.slide &&
      !text &&
      !field.math &&
      emptyBodyAt !== undefined &&
      !value.slice(Math.min(from, emptyBodyAt), Math.max(from, emptyBodyAt)).trim();
    const leading = padded ? text.length - text.trimStart().length : 0;
    const expected = padded ? text.trim() : text;
    if (
      next.view.fields.length !== current.view.fields.length + Number(!!addedExit) ||
      current.view.fields.some((old, j) => {
        const f = next.view.fields[addedExit && j > k ? j + 1 : j];
        return (
          !f ||
          f.math !== old.math ||
          f.address !== old.address ||
          f.text !== (j === k ? expected : old.text) ||
          f.cell?.row !== old.cell?.row ||
          f.cell?.column !== old.cell?.column
        );
      }) ||
      (!blankCell && !blankSlide && next.ranges[k] !== from + leading + prefix.length)
    )
      return null;
    return { from, to, next, replacement, leading };
  }
  function reprojectInvocation(index: number, value: string) {
    // A loop can change the number of displayed rows, and depends on
    // its register declaration. Only a full document can recompile it.
    if (loopOffsets.has(blocks[index]!.block)) return false;
    const origin = macroOrigins.get(blocks[index]!.block)!;
    const { invocation } = origin;
    const command = /^\\[A-Za-z]+/u.exec(invocation)?.[0];
    if (!command || /^\\[A-Za-z]+/u.exec(value)?.[0] !== command) return false;
    // Re-project just this invocation. One change can shift source
    // locations on every generated sibling, including noneditable blocks.
    let at = index;
    let end = at + 1;
    while (at && macroOrigins.get(blocks[at - 1]!.block)?.call === origin.call) at--;
    while (end < blocks.length && macroOrigins.get(blocks[end]!.block)?.call === origin.call) end++;
    const before = blocks.slice(at, end);
    if (joined(before) !== invocation) return false;
    const fragment = compileScientex(
      "\\begin{document}\n" + value + "\n\\end{document}",
      0,
      doc.setup,
    );
    const next = projectBlockMacros(fragment, preamble);
    if (next.length !== before.length) return false;
    const items: Entry[] = [];
    for (const [k, block] of next.entries()) {
      const prior = before[k]!;
      const mapping = macroOrigins.get(block);
      if (
        !mapping ||
        mapping.invocation !== value ||
        block.node.type !== prior.block.node.type ||
        block.node.attrs?.kind !== prior.block.node.attrs?.kind
      )
        return false;
      const rebound = { ...block, id: prior.block.id };
      macroOrigins.set(rebound, mapping);
      const item = describe(rebound, prior.gap, context, blocks[at + k - 1]?.gap ?? "");
      if (!item.view.tree && prior.view.tree) return false;
      items.push(item);
    }
    if (joined(items) !== value) return false;
    return { at, before, items };
  }
  // A transformed heading, counter, or formula cannot be edited by
  // guessing which bytes produced it. Re-parse the exact caller source
  // instead. Source receipts and edits in the drawer share this step.
  function invocationStep(index: number, value: string): Step | undefined {
    const group = reprojectInvocation(index, value);
    if (!group) return;
    const { at, before, items } = group;
    const point = (entries: Entry[]) => {
      const preferred = entries[index - at]!.view.fields.length
        ? index - at
        : entries.findIndex((item) => item.view.fields.length);
      return { block: preferred < 0 ? index : at + preferred, field: 0, caret: 0 };
    };
    const step: Step = {
      at,
      before: { items: before, point: point(before) },
      after: { items, point: point(items) },
    };
    invocationEdits.add(step);
    return step;
  }
  function replaceArgument(point: InkPoint, text: string, group?: object) {
    const current = blocks[point.block]!;
    const origin = macroOrigins.get(current.block)!;
    const field = current.view.fields[point.field];
    const from = current.ranges[point.field];
    if (
      !field ||
      from === undefined ||
      text === field.text ||
      text.length > 256 ||
      unsafe.test(text) ||
      !Number.isInteger(point.caret) ||
      point.caret < 0 ||
      point.caret > text.length
    )
      return false;
    const to = from + field.text.length;
    const { invocation } = origin;
    if (
      invocation[from - 1] !== "{" ||
      invocation[to] !== "}" ||
      invocation.slice(from, to) !== field.text
    )
      return false;
    const value = invocation.slice(0, from) + text + invocation.slice(to);

    const reprojected = reprojectInvocation(point.block, value);
    if (!reprojected) return false;
    const { at, before, items } = reprojected;
    const delta = text.length - field.text.length;
    for (const [k, item] of items.entries()) {
      const prior = before[k]!;
      // All mirrors of this source range must agree. A change cannot
      // erase a different argument or silently move it to another owner.
      if (
        item.view.fields.length !== prior.view.fields.length ||
        item.view.fields.some((f, j) => {
          const offset = prior.ranges[j]!;
          return (
            item.ranges[j] !== offset + (offset > from ? delta : 0) ||
            f.text !== (offset === from ? text : prior.view.fields[j]!.text)
          );
        })
      )
        return false;
    }
    const priorCaret = Math.max(
      0,
      Math.min(field.text.length, point.caret + field.text.length - text.length),
    );
    const step: Step = {
      at,
      before: { items: before, point: { ...point, caret: priorCaret } },
      after: { items, point: { ...point } },
      fieldRange: { from, beforeEnd: to, afterEnd: from + text.length },
    };
    invocationEdits.add(step);
    return commit(step, { from, to, text, tail: group && text.length - point.caret }, group);
  }
  function prepareField(current: Entry, point: InkPoint, text: string, deleting = false) {
    const field = current.view.fields[point.field];
    if (
      !field ||
      (current.view.listing
        ? /[\r\n]/u.test(text) ||
          (current.block.node.attrs?.environment === "verbatim"
            ? /\\end\s*\{\s*verbatim\s*\}/u.test(text)
            : /\\end\s*\{\s*lstlisting\s*\}/u.test(text))
        : unsafeFieldText(field, text)) ||
      text.length - field.text.length > editableFragmentLimit ||
      !Number.isInteger(point.caret) ||
      point.caret < 0 ||
      point.caret > text.length ||
      field.text === text
    )
      return null;
    const change = changeField(current, point.field, text, deleting ? "deletion" : "typing");
    // Removing the only literal between two operators can erase its caret
    // entirely or let a control word consume the next token. Try an empty
    // math group only when literal deletion cannot retain the same fields.
    // The same source, table and field checks must pass for this edit too.
    if (
      !change &&
      !text &&
      field.math &&
      !current.textArgumentRanges?.has(current.ranges[point.field]!)
    )
      return changeField(current, point.field, text, "emptyMath");
    return change;
  }
  function pageLabel(source: string, firstBlock: number) {
    if (projected !== doc.blocks) {
      source = source.replace(/\\([A-Za-z]+title)\b/gu, (token, name: string) => {
        for (let i = Math.min(firstBlock, blocks.length - 1); i >= 0; i--) {
          const title = macroOrigins.get(blocks[i]!.block)?.prologue?.titles.get(name);
          // A control word immediately preceding the title must end before
          // its first letter (e.g. \bfseries\parttitle).
          if (title !== undefined) return " " + title;
        }
        return token;
      });
    }
    const colorName = /\\color\{([\w-]+)\}/u.exec(source)?.[1];
    const color = colorName && context.colors[colorName];
    const text = source
      .replace(
        /\\(?:small|footnotesize|sffamily|rmfamily|normalfont|bfseries)\b|\\color\{[\w-]+\}/gu,
        "",
      )
      .replace(/\s*\\quad\b\s*/gu, "\u2003")
      .trim();
    return {
      // Omit unresolved commands from the non-editable running matter.
      text: /[\\{}$]/u.test(text) ? "" : text,
      sans: /\\sffamily\b/u.test(source),
      ...(/\\bfseries\b/u.test(source) ? { bold: true } : {}),
      scale: /\\footnotesize\b/u.test(source) ? 0.8 : /\\small\b/u.test(source) ? 0.9 : 1,
      ...(color ? { color } : {}),
    };
  }
  const paper: InkDocument = {
    paragraphLayout(index) {
      const entry = blocks[index];
      if (
        !entry ||
        entry.block.node.type !== "paragraph" ||
        !entry.view.tree ||
        entry.view.alignment ||
        entry.view.placeholder ||
        entry.view.callout
      )
        return;
      const previous = blocks[index - 1];
      const gap = macroOrigins.get(entry.block)?.gap ?? entry.gap;
      // Display math can interrupt a paragraph. Its following source line
      // continues at the margin unless an actual blank line intervenes.
      const starts =
        !previous ||
        (!previous.view.heading &&
          /\n[ \t]*\r?\n/u.test(macroOrigins.get(previous.block)?.gap ?? previous.gap));
      return {
        justify: profile.textAlign === "justify",
        indent: starts && !entry.view.noIndent ? Math.max(0, profile.paragraphIndentEm) : 0,
        gap: /\n[ \t]*\r?\n/u.test(gap) ? Math.max(0, profile.paragraphGapEm) : 0,
      };
    },
    runningPage(page, firstBlock = 0) {
      const { head, foot } = latexRunningPageFields(running, page, "", "");
      return {
        head: head.map((field) => pageLabel(field, firstBlock)),
        foot: foot.map((field) => pageLabel(field, firstBlock)),
        headRule: running.style === "fancy" ? (running.headRulePt * 96) / 72.27 : 0,
        footRule: running.style === "fancy" ? (running.footRulePt * 96) / 72.27 : 0,
        headGap: running.headSepIn * 96,
        footGap: running.footSkipIn * 96,
      };
    },
    ...(page ? { page } : {}),
    replaceCells,
    selectionSteps,
    selectionBounds,
    selection,
    replaceSelection(version, from, to, text, unit, typingGroup) {
      const entry = blocks[from.block];
      // The printed title and the text after it are far apart in the source.
      if (touchesTitle(from, to))
        return version === revision && typeof unit !== "number" && replaceInTitle(from, to, text);
      if (entry && macroOrigins.has(entry.block)) {
        if (
          version !== revision ||
          unit !== undefined ||
          from.block !== to.block ||
          from.field !== to.field ||
          !Number.isInteger(from.caret) ||
          !Number.isInteger(to.caret) ||
          from.caret < 0 ||
          to.caret < from.caret
        )
          return false;
        const field = entry.view.fields[from.field];
        if (!field || to.caret > field.text.length) return false;
        return replaceArgument(
          { ...from, caret: from.caret + text.length },
          field.text.slice(0, from.caret) + text + field.text.slice(to.caret),
        );
      }
      return replaceSelection(version, from, to, text, unit, typingGroup);
    },
    clipboard(version, from, to, unit) {
      if (!touchesTitle(from, to)) return clipboard(version, from, to, unit);
      const plain = selection(version, from, to);
      return plain === null ? null : { plain };
    },
    localClipboardSource,
    paste(version, from, to, payload, unit) {
      if (touchesTitle(from, to))
        return (
          version === revision &&
          !payload.localOnly &&
          replaceInTitle(from, to, payload.plain.trim().replace(/\s*[\r\n]\s*/gu, " "))
        );
      // A single literal field does not need a block splice. Reuse the same
      // constraints as typing, especially inside cells, headings and scripts.
      if (
        unit === undefined &&
        payload.plain === payload.markup &&
        !/[\r\n]/u.test(payload.plain) &&
        from.block === to.block &&
        from.field === to.field
      ) {
        const field = blocks[from.block]?.view.fields[from.field];
        if (
          !field ||
          from.caret < 0 ||
          to.caret > field.text.length ||
          from.caret > to.caret ||
          !Number.isInteger(from.caret) ||
          !Number.isInteger(to.caret)
        )
          return false;
        // A plain paragraph can straddle an input. Keep the actual selection
        // offsets until the project writer has chosen its physical owners.
        const entry = blocks[from.block]!;
        if (owner.projectSelection && owner.read && from.caret < to.caret && plain(entry)) {
          const at = start(from.block);
          if (
            !owner.read()?.map({
              snapshotId: snapshot.id,
              assembled: { from: at, to: at + entry.source.length },
            })
          )
            return replaceSelection(version, from, to, payload.plain);
        }
        const value = field.text.slice(0, from.caret) + payload.plain + field.text.slice(to.caret);
        return paper.replace(version, { ...from, caret: from.caret + payload.plain.length }, value);
      }
      return paste(version, from, to, payload, unit);
    },
    get length() {
      return blocks.length;
    },
    get revision() {
      return revision;
    },
    get canUndo() {
      return undo.length > 0;
    },
    get canRedo() {
      return redo.length > 0;
    },
    blockIdentity(i) {
      return blocks[i]!.source;
    },
    block(i) {
      return blocks[i]!.view;
    },
    actions,
    transform,
    command,
    replaceFields(version, updates) {
      if (version !== revision || !updates.length) return false;
      const first = updates[0]!.point;
      const last = updates[updates.length - 1]!.point;
      if (first.block < 0 || last.block >= blocks.length || first.block > last.block) return false;
      const items = blocks.slice(first.block, last.block + 1);
      const inTitle = items.some((item) => item.title);
      const staged = items.map((item, j) => (item.title ? typed(first.block + j)! : item));
      const patches: LatexSourceEdit["patches"][number][] = [];
      let previous: InkPoint | undefined;
      // Validate everything before writing. The session writer also requires the
      // entire slice to map to one physical owner in one occurrence.
      for (const { point, text } of updates) {
        if (
          previous &&
          (point.block < previous.block ||
            (point.block === previous.block && point.field <= previous.field))
        )
          return false;
        previous = point;
        const index = point.block - first.block;
        const current = staged[index];
        if (!current) return false;
        const changed = prepareField(current, point, text);
        if (!changed) return false;
        staged[index] = changed.next;
        if (!inTitle) continue;
        const entry = items[index]!;
        const field = entry.view.fields[point.field]!.text;
        if (macroOrigins.has(entry.block) || changed.to - changed.from !== field.length)
          return false;
        const start = fieldStart(point.block) + entry.ranges[point.field]!;
        const end = start + field.length;
        patches.push({ start, end, expected: field, replacement: changed.replacement });
      }
      if (inTitle)
        return writeSource(
          { source: snapshot.source, patches: patches.sort((a, b) => a.start - b.start) },
          "edit",
        );
      return commit({
        at: first.block,
        before: { items, point: { ...first, caret: 0 } },
        after: { items: staged, point: { ...first } },
      });
    },
    typeText(version, point, text, selectionEnd = point.caret) {
      if (version !== revision) return false;
      // Ordinary field input writes an address literally, without shortcuts or escapes.
      if (blocks[point.block]?.view.fields[point.field]?.address) return false;
      if (text === "/" || text === "^" || text === "_") {
        const target = editTarget(blocks, point, selectionEnd);
        if (
          target?.field.math &&
          !target.current.textArgumentRanges?.has(target.current.ranges[point.field]!)
        )
          return insertMathStructure(edit, target, text === "/" ? "frac" : text, true)
            ? "inserted"
            : false;
      }
      if (selectionEnd !== point.caret || !/^[ %&_#${}^~]$/u.test(text)) return false;
      const { block: i, field: k, caret } = point;
      const current = typed(i);
      const field = current?.view.fields[k];
      if (text === "$" && field?.cell && current) {
        if (!field.math) return transform(version, point, caret, "inlineMath") ? "inserted" : false;
        // The opening shortcut already inserted both delimiters. Step out of
        // the formula without adding a second closing delimiter or undo entry.
        const next = current.view.fields[k + 1];
        if (
          caret === field.text.length &&
          next &&
          !next.math &&
          next.cell?.row === field.cell.row &&
          next.cell.column === field.cell.column &&
          current.source[current.ranges[k + 1]! - 1] === "$"
        )
          return "advance";
      }
      if (
        !current ||
        !field ||
        field.math ||
        current.view.listing ||
        current.owners[k] ||
        !Number.isInteger(caret) ||
        caret < 0 ||
        caret > field.text.length
      )
        return false;
      const from = current.ranges[k]! + caret;
      if (text === " ") {
        if (current.block.node.type !== "paragraph" || from > 6) return false;
        const prefix = current.source.slice(0, from);
        if (!/^(?:[-+*>]|1\.|(?:\\#){1,3})$/u.test(prefix)) return false;
        const rest = current.source.slice(from);
        const lineEnd = edit.lineEnd(i);
        const env = prefix === ">" ? "quote" : prefix === "1." ? "enumerate" : "itemize";
        const heading = ["", "section", "subsection", "subsubsection"][prefix.length / 2];
        const value = prefix.startsWith("\\#")
          ? "\\" + heading + "{" + rest + "}"
          : "\\begin{" +
            env +
            "}" +
            lineEnd +
            (env === "quote" ? "" : "\\item ") +
            rest +
            lineEnd +
            "\\end{" +
            env +
            "}";
        const next = compile(current, value, false, current.gap, true);
        if (!next?.view.fields.length) return false;
        // The literal space is its own edit so undo restores the entire prefix.
        const literal = field.text.slice(0, caret) + " " + field.text.slice(caret);
        if (!paper.replace(version, { ...point, caret: caret + 1 }, literal)) return false;
        const typed = blocks[i]!;
        return commit({
          at: i,
          before: { items: [typed], point: { ...point, caret: caret + 1 } },
          after: { items: [next], point: { block: i, field: 0, caret: 0 } },
        })
          ? "converted"
          : "inserted";
      }
      const escaped = escapeText(text);
      const next = compile(
        current,
        current.source.slice(0, from) + escaped + current.source.slice(from),
        needsWrapper(current),
      );
      if (!next) return false;
      const target = next.ranges.indexOf(from + escaped.length);
      const tail = next.view.fields[target];
      if (!tail || tail.math || tail.text !== field.text.slice(caret)) return false;
      return commit(
        {
          at: i,
          before: { items: [current], point },
          after: { items: [next], point: { block: i, field: target, caret: 0 } },
        },
        { from, to: from, text: escaped },
      )
        ? "inserted"
        : false;
    },
    eraseSymbol(version, point, backward) {
      const i = point.block;
      const current = typed(i);
      if (version !== revision || !current) return false;
      const field = current.view.fields[point.field];
      if (field?.math && (point.caret === 0 || point.caret === field.text.length || field.cell)) {
        const target = editTarget(blocks, point, point.caret);
        if (!target) return false;
        if (eraseOperatorPrefix(edit, target, backward)) return true;
        if (!field.text && eraseEmptyMath(edit, target, backward)) return true;
        if (field.cell) return eraseCellSymbol(edit, target, backward);
      }
      // Only the exact gap between two literal fields may be removed.
      // Never match through a group, script, table boundary or macro.
      const k = backward ? point.field - 1 : point.field;
      const left = current.view.fields[k];
      const right = current.view.fields[k + 1];
      if (!left || !right || left.math !== right.math) return false;
      const separator = left.math && right.text.startsWith(" ") ? 1 : 0;
      if (backward ? point.caret !== separator : point.caret !== left.text.length) return false;
      const from = current.ranges[k]! + left.text.length;
      const to = current.ranges[k + 1]!;
      const gap = current.source.slice(from, to);
      if (left.math) {
        const name = /^\\([a-zA-Z]+)$/u.exec(gap)?.[1];
        if (!name || !mathSymbol(name) || Object.hasOwn(context.setup?.math.macros ?? {}, name))
          return false;
      } else if (!/^\\(?:[%&_#${}]|textascii(?:circum|tilde)\{\})$/u.test(gap)) return false;
      const next = compile(
        current,
        current.source.slice(0, from) + current.source.slice(to + separator),
        !left.math && needsWrapper(current),
      );
      if (
        !next ||
        next.ranges[k] !== current.ranges[k] ||
        next.view.fields.length !== current.view.fields.length - 1 ||
        next.view.fields[k]?.math !== left.math ||
        next.view.fields[k].text !== left.text + right.text.slice(separator)
      )
        return false;
      return commit(
        {
          at: i,
          before: { items: [current], point },
          after: { items: [next], point: { block: i, field: k, caret: left.text.length } },
        },
        { from, to: to + separator, text: "" },
      );
    },
    typeMath(version, point, text) {
      const { block: i, field: k, caret } = point;
      const current = typed(i);
      const field = current?.view.fields[k];
      if (
        version !== revision ||
        !current ||
        !field ||
        field.address ||
        (!field.math && !field.cell && !current.view.paragraph) ||
        caret < 1 ||
        caret > text.length
      )
        return false;
      // An international keyboard can produce non-ASCII letters while a
      // command is in progress. Keep them editable, never transliterate or
      // write an unrecognized command into the document.
      const match = /\\([\p{L}\p{M}]{0,64})([ +\-=/,()]?)$/u.exec(text.slice(0, caret));
      if (!match) return false;
      const { index: start } = match;
      const tail = text.slice(caret);
      const end = field.text.length - tail.length;
      if (end < start || !field.text.startsWith(text.slice(0, start)) || !field.text.endsWith(tail))
        return false;
      const name = match[1]!;
      if (Object.hasOwn(context.setup?.math.macros ?? {}, name)) return false;
      const glyph = mathSymbol(name);
      if (!match[2])
        return {
          preview: glyph ?? match[0],
          choices: [...mathTemplates.filter((t) => t.name.startsWith(name)), ...symbolChoices(name)]
            .filter((choice) => !Object.hasOwn(context.setup?.math.macros ?? {}, choice.name))
            .sort((a, b) => Number(b.name === name) - Number(a.name === name))
            .slice(0, 8)
            .map(({ name, glyph }) => ({
              label: glyph + "  \\" + name,
              insert: "\\" + name + " ",
              from: start,
              to: caret,
            })),
        };
      const template = mathTemplates.find((t) => t.name === name);
      if (template && match[2] === " ") {
        const target = editTarget(blocks, { ...point, caret: start }, end);
        return !!target && insertMathStructure(edit, target, template.name);
      }
      // Keep the typed delimiter, which separates the command from any following letters.
      // Commit only when the compiler finds an editable continuation at that exact offset.
      const offset = current.ranges[k]!;
      if (!glyph) return false;
      const group = current.singleTokenRanges?.has(offset);
      const from = group ? offset : offset + start;
      const to = group ? offset + field.text.length : offset + end;
      const wrap = !field.math;
      // A text label inside math (including a user-defined text macro) needs
      // math mode locally. Keep its following text and its source owner intact.
      const inLabel = current.textArgumentRanges?.has(offset);
      const replacement = inLabel
        ? "\\ensuremath{\\" + name + "}" + match[2]
        : wrap
          ? "$" + match[0] + "$"
          : group
            ? "{" + text + "}"
            : match[0];
      const value = current.source.slice(0, from) + replacement + current.source.slice(to);
      const cell = current.owners[k];
      if (
        cell &&
        numericCellRefuses(
          current.block.node.attrs?.sourceMeta?.columnKinds ?? undefined,
          cell.column,
          current.source,
          cell.loc,
          value.slice(cell.loc.from, cell.loc.to + replacement.length - (to - from)),
        )
      )
        return false;
      const next = compile(current, value);
      if (!next) return false;
      const target = next.ranges.indexOf(
        offset + caret - 1 + (inLabel ? "\\ensuremath{}".length : Number(group || wrap)),
      );
      const continuation = next.view.fields[target];
      if (
        !continuation?.math ||
        continuation.text !== match[2] + (wrap ? "" : tail) ||
        continuation.cell?.row !== field.cell?.row ||
        continuation.cell?.column !== field.cell?.column
      )
        return false;
      return commit(
        {
          at: i,
          before: { items: [current], point: { ...point, caret: start } },
          after: { items: [next], point: { block: i, field: target, caret: 1 } },
        },
        { from, to, text: replacement },
      );
    },
    replace(version, point, text, group) {
      const i = point.block;
      const current = typed(i);
      if (version !== revision || !current) return false;
      // A formula edit can rewrite the group around it, so each one stays its own step.
      const field = current.view.fields[point.field];
      if (!field) return false;
      const typingGroup = field.math ? undefined : group;
      if (macroOrigins.has(current.block)) return replaceArgument(point, text, typingGroup);
      // A selected separator or a virtual keyboard deletion may reach
      // input without a preceding physical Backspace keydown.
      if (!text && point.caret === 0 && field.math && field.cell && /^ +$/u.test(field.text)) {
        const target = editTarget(blocks, point, point.caret);
        if (target && eraseCellSymbol(edit, target, true)) return true;
      }
      const changed = prepareField(current, point, text);
      if (!changed) {
        // Without its last letter a field can leave the page. Delete that as a selection,
        // which moves the caret to a field that remains.
        const end = field.text.length - text.length + point.caret;
        return (
          current.view.fields.length > 1 &&
          !field.math &&
          !text.trim() &&
          Number.isInteger(point.caret) &&
          point.caret >= 0 &&
          point.caret <= text.length &&
          end > point.caret &&
          text === field.text.slice(0, point.caret) + field.text.slice(end) &&
          (paper.replaceSelection?.(version, point, { ...point, caret: end }, "") ?? false)
        );
      }
      const prior = Math.max(
        0,
        Math.min(field.text.length, point.caret + field.text.length - text.length),
      );
      return commitField(
        current,
        { ...point, caret: prior },
        { ...point },
        text,
        changed,
        typingGroup,
      );
    },
    history(forward) {
      const stack = forward ? redo : undo;
      const step = stack.at(-1);
      if (!step) return false;
      if ("replay" in step) {
        const edit = replayEdit(
          snapshot.source,
          step.replay,
          "changes" in step.replay ? owner.read?.() : undefined,
        );
        return !!edit && writeSource(edit, forward ? "redo" : "undo", { step });
      }
      return write(step, forward ? "redo" : "undo");
    },
    subscribe(listener) {
      observers.add(listener);
      return () => {
        observers.delete(listener);
      };
    },
    reveal(i) {
      if (!stale && blocks[i]) owner.reveal(sourceStart(i));
    },
  };
  return {
    paper,
    citationTarget,
    projection: () => doc,
    historyChange: () => lastChange,
    historyDelta: () => lastDelta,
    mergedTypingPrefix: () =>
      merged && lastChange === "edit" && merged.delta === lastDelta ? merged.prefix : undefined,
    restoreProjectHistory(
      identity: SourceOwner,
      back: readonly (readonly FileDelta[])[],
      ahead: readonly (readonly FileDelta[])[],
    ) {
      const project = owner.read?.();
      if (
        stale ||
        writing ||
        revision ||
        undo.length ||
        redo.length ||
        !owner.history?.ownsHistory ||
        !identity.files?.length ||
        project?.editorSnapshot !== snapshot ||
        !project.files ||
        !(back.length + ahead.length) ||
        back.length + ahead.length > 500
      )
        return false;
      const allowed = new Set<string>();
      for (const file of identity.files) {
        const now = project.files.get(file.path);
        if (
          allowed.has(file.path) ||
          !now?.owner ||
          now.truncated ||
          now.owner.documentId !== file.documentId ||
          now.owner.editVersion !== file.editVersion ||
          now.contents !== file.contents
        )
          return false;
        allowed.add(file.path);
      }
      const priorUndo = restoredProjectSteps(project.files, allowed, back, false);
      const priorRedo = restoredProjectSteps(project.files, allowed, ahead, true);
      if (!priorUndo || !priorRedo) return false;
      undo.push(...priorUndo);
      redo.push(...priorRedo);
      return true;
    },
    restoreHistory(back: readonly Delta[], ahead: readonly Delta[]) {
      if (
        stale ||
        writing ||
        undo.length ||
        redo.length ||
        revision ||
        back.length + ahead.length > 500 ||
        !(back.length + ahead.length) ||
        (snapshot.rootSource !== undefined && snapshot.rootSource !== snapshot.source) ||
        (owner.identity?.files && owner.identity.files.length !== 1) ||
        (owner.read && owner.read()?.editorSnapshot !== snapshot)
      )
        return false;
      const priorUndo = restoredSteps(snapshot.source, back, false);
      const priorRedo = restoredSteps(snapshot.source, ahead, true);
      if (!priorUndo || !priorRedo) return false;
      undo.push(...priorUndo);
      redo.push(...priorRedo);
      return true;
    },
    editSource(edit: LatexSourceEdit, expected: LatexEditorSourceSnapshot): boolean | undefined {
      if (expected !== snapshot || stale || writing || edit.source !== snapshot.source)
        return false;
      if (edit.physical) return;
      if (edit.root && edit.root.source !== snapshot.rootSource) return false;
      if (!edit.patches.length && !edit.root?.patches.length) return false;
      return writeSource(edit, "edit");
    },
    /**
     * Adds authored source at the caret, or after its block, with the declarations it needs.
     * They can belong to the root and the text to a file it includes, so both go to the host
     * as one edit and come back as one step.
     */
    insertSource(
      place: { point: InkPoint; end: number },
      insertion: SourceInsertion,
      expected: LatexEditorSourceSnapshot,
    ): boolean {
      if (expected !== snapshot || stale || writing) return false;
      const plan = planSourceInsertion(edit, place, insertion, paragraphSuffix);
      return !!plan && writeSource(plan.edit, "edit", plan.value);
    },
    adoptSource(
      next: LatexEditorSourceSnapshot,
      previous: SourceOwner | undefined,
      identity: SourceOwner | undefined,
      nextProjection?: LatexVisualDocument,
    ) {
      const history = owner.history;
      if (
        !history?.ownsHistory ||
        stale ||
        writing ||
        !previous ||
        !identity ||
        owner.read?.()?.editorSnapshot !== next ||
        next === snapshot
      )
        return false;
      const projection = nextProjection ?? compileScientex(next.source, 0, next.setupSource);
      if (projection.source !== next.source) return false;
      const receipt = history.take(
        previous,
        identity,
        snapshot.rootSource,
        next.rootSource,
        snapshot.source,
        next.source,
      );
      if (!receipt?.inverse || receipt.inverse.source !== next.source) return false;
      return installSource(next, projection, receipt.inverse, "edit");
    },
    retain(identity: SourceOwner | undefined) {
      if (!owner.history || !identity || stale || !owner.history.ownsHistory) return;
      retained.set(owner.history, {
        owner: identity,
        generation: owner.history.historyState().generation,
        snapshot,
        first,
        blocks,
        undo,
        redo,
      });
    },
    // Undefined leaves structural changes to the regular source editor.
    // A rejected verified write must never be retried by a second writer.
    editInvocation(index: number, value: string, expected: LatexEditorSourceSnapshot) {
      if (expected !== snapshot || stale || writing) return false;
      const entry = blocks[index];
      const origin = entry && macroOrigins.get(entry.block);
      if (!entry || !origin) return;
      if (loopOffsets.has(entry.block)) {
        const from = sourceStart(index);
        if (!snapshot.source.startsWith(origin.invocation, from)) return false;
        const patch = latexOwnedSourcePatch(
          snapshot.source,
          from,
          from + origin.invocation.length,
          value,
        );
        return !!patch && writeSource({ source: snapshot.source, patches: [patch] }, "edit");
      }
      const step = invocationStep(index, value);
      return step ? commit(step) : undefined;
    },
    // In-place LaTeX edits of one editable block belong to the same
    // undo stack as typing. A structural change still needs full projection.
    editBlockSource(index: number, value: string, expected: LatexEditorSourceSnapshot) {
      if (expected !== snapshot || stale || writing) return false;
      const entry = blocks[index];
      if (
        !entry?.view.fields.length ||
        entry.title ||
        macroOrigins.has(entry.block) ||
        !value.trim()
      )
        return;
      const patch = latexOwnedSourcePatch(entry.source, 0, entry.source.length, value);
      if (!patch) return false;
      const next = compile(entry, value);
      if (
        !next?.view.fields.length ||
        next.block.node.attrs?.kind !== entry.block.node.attrs?.kind ||
        next.source !== value
      )
        return;
      return commit({
        at: index,
        before: { items: [entry], point: sourcePoint(entry, index, patch.start) },
        after: {
          items: [next],
          point: sourcePoint(next, index, patch.start + patch.replacement.length),
        },
      });
    },
    // A verified Source receipt can extend the same history without writing
    // the change a second time. Keep structural edits within one verified block.
    adopt(
      next: LatexEditorSourceSnapshot,
      previous: SourceOwner | undefined,
      identity: SourceOwner | undefined,
    ) {
      const history = owner.history;
      if (
        !history?.ownsHistory ||
        stale ||
        writing ||
        !previous ||
        !identity ||
        preamble !== next.setupSource.slice(0, latexPreambleEnd(next.setupSource))
      )
        return false;
      const patch = latexOwnedSourcePatch(snapshot.source, 0, snapshot.source.length, next.source);
      if (!patch) return false;
      const i = blocks.findIndex(
        (b, j) => start(j) <= patch.start && start(j) + b.source.length >= patch.end,
      );
      if (i < 0) return false;
      const project = owner.read?.(),
        at = start(i);
      const old = blocks[i]!,
        from = patch.start - at;
      if (old.title) return false;
      const value =
        old.source.slice(0, from) + patch.replacement + old.source.slice(patch.end - at);
      if (
        !project ||
        project.editorSnapshot !== next ||
        !value.trim() ||
        !project.map({
          snapshotId: next.id,
          assembled: { from: at, to: at + value.length },
        })
      )
        return false;
      const accept = (step: Step) => {
        const receipt = history.take(
          previous,
          identity,
          snapshot.rootSource,
          next.rootSource,
          snapshot.source,
          next.source,
        );
        if (!receipt) return false;
        retained.delete(history);
        // Single-file hosts take ranges in the displayed source. A project
        // receipt also identifies the physical owner of a deleted range.
        if (identity.files && receipt.inverse) step.inverse = localInverse(receipt.inverse);
        if (step.before.items.length === 1 && step.after.items.length === 1) {
          blocks[i] = step.after.items[0]!;
          shift(i, value.length - old.source.length);
        } else {
          blocks.splice(step.at, step.before.items.length, ...step.after.items);
          index();
        }
        change(snapshot.source, patch);
        snapshot = next;
        revision++;
        record(step);
        return publishEdit(step.after.point, step.at, step.before.items, step.after.items);
      };
      if (macroOrigins.has(old.block)) {
        const step = invocationStep(i, value);
        return !!step && accept(step);
      }
      const matches = old.ranges.flatMap((offset, k) =>
        offset <= from && patch.end - at <= offset + old.view.fields[k]!.text.length ? [k] : [],
      );
      let item: Entry | undefined;
      let before: InkPoint | undefined;
      let point: InkPoint | undefined;
      if (matches.length === 1 && !unsafe.test(patch.replacement)) {
        const field = matches[0]!;
        const offset = old.ranges[field]!;
        const text = value.slice(
          offset,
          offset + old.view.fields[field]!.text.length + value.length - old.source.length,
        );
        item = changeField(old, field, text)?.next;
        before = { block: i, field, caret: from - offset };
        point = { block: i, field, caret: from - offset + patch.replacement.length };
      }
      if (!item) {
        // Removing a command can change the number and order of fields
        // without changing the enclosing table or paragraph. Recompile the
        // exact accepted bytes and locate the caret separately on each side.
        if (!old.view.tree || !old.view.fields.length) return false;
        const compiled = compile(old, value);
        if (!compiled?.view.fields.length || !!old.view.table !== !!compiled.view.table)
          return false;
        item = compiled;
        before = sourcePoint(old, i, from);
        point = sourcePoint(item, i, from + patch.replacement.length);
      }
      if (!point || !before || !item.view.tree || item.source !== value) return false;
      return accept({
        at: i,
        before: { items: [old], point: before },
        after: { items: [item], point },
      });
    },
    get graphicsPaths() {
      return graphicsPaths;
    },
    get hasFigures() {
      return blocks.some((b) => b.view.figure);
    },
    get canOpen() {
      return !stale;
    },
    blockForOffset(offset: number): number | null {
      if (!blocks.length) return null;
      let lo = 0,
        hi = blocks.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >>> 1;
        if (start(mid) <= offset) lo = mid;
        else hi = mid - 1;
      }
      // The prefix sum directory assigns the physical bytes to the
      // last repetition. Reveal the start of the output in Visual.
      const block = blocks[lo]!.block;
      if (loopOffsets.has(block)) {
        const call = macroOrigins.get(block)!.call;
        while (lo > 0 && macroOrigins.get(blocks[lo - 1]!.block)?.call === call) lo--;
      }
      return lo;
    },
    offsetOfBlock(i: number): number {
      return i >= 0 && i < blocks.length ? sourceStart(i) : first;
    },
    offsetOfPoint(
      point: InkPoint,
      endCaret?: number,
    ): { readonly from: number; readonly to: number } | null {
      const entry = blocks[point.block];
      if (!entry || stale) return null;
      const base = fieldStart(point.block);
      const origin = macroOrigins.get(entry.block);
      if (origin && !entry.view.fields.length)
        return { from: base, to: base + origin.invocation.length };
      const localFrom = pointByteOffset(entry, point.field, point.caret);
      if (localFrom === null) return { from: base, to: base + entry.source.length };
      const localTo =
        endCaret !== undefined
          ? (pointByteOffset(entry, point.field, endCaret) ?? localFrom)
          : localFrom;
      return {
        from: base + Math.min(localFrom, localTo),
        to: base + Math.max(localFrom, localTo),
      };
    },
    selectedRange,
    sourceContext(i: number, field: number | undefined, artwork?: string) {
      const entry = blocks[i];
      if (!entry || stale || entry.title || macroOrigins.has(entry.block)) return null;
      return sourceContext(entry, field, artwork);
    },
    blockSource(i: number): {
      readonly from: number;
      readonly to: number;
      readonly source: string;
      readonly label: string;
    } | null {
      const entry = blocks[i];
      if (!entry || stale) return null;
      const from = sourceStart(i);
      const source = macroOrigins.get(entry.block)?.invocation ?? entry.source;
      return {
        from,
        to: from + source.length,
        source,
        label: entry.view.protectedBlock?.label ?? protectedBlockLabel(entry.block),
      };
    },
    get eligible() {
      return (
        supportedLayout &&
        !stale &&
        !doc.generated &&
        projected === doc.blocks &&
        blocks.some((b) => b.view.fields.length) &&
        blocks.every(
          (b) =>
            b.view.pageBreak ||
            (b.view.tree &&
              !b.hasProtectedChip &&
              !b.view.table?.cells.some((row) => row.some((c) => c.locked))),
        )
      );
    },
    figure(i: number) {
      const b = blocks[i],
        attrs = b?.block.node.attrs;
      return b?.view.figure && attrs
        ? {
            path: String(attrs.path),
            alt: String(attrs.caption ?? ""),
            options: String(attrs.figureOptions ?? ""),
            width: String(attrs.figureWidth ?? ""),
          }
        : null;
    },
    artwork(i: number, panelId: string) {
      return blocks[i]?.panelArtworks?.get(panelId) ?? null;
    },
    labels: () => context.labelsList,
    citations: () => context.citationsList,
    // Refresh generated display fragments without publishing an edit, moving
    // the caret, advancing the source revision, or replacing the undo history.
    setBibliography(next: InkBibliography | undefined) {
      if (stale || writing || next === bibliography) return false;
      bibliography = next;
      return !!refreshContextIfStructural([], [], true);
    },
    get editable() {
      return blocks.some((b) => b.view.fields.length > 0);
    },
    current: () => snapshot,
    valid: () => !stale,
  };
}
