import { allowsCellEdit } from "./inkTableEditing";
import type { InkPoint } from "../display";
import { latexLabelInventory } from "../latexLabelAuthoring";
import { ensureLatexPackages } from "../latexPackages";
import {
  latexOwnedSourcePatch,
  type LatexEditorSourceSnapshot,
  type LatexSourceEdit,
} from "../latexSourceEditPlan";
import { latexDocumentBoundary, latexPreambleEnd } from "../latexSourceSyntax";
import { compileScientex } from "../latexVisualDocument";
import { macroOrigins } from "./inkBlockMacros";
import { bodyPoint } from "./inkCommands";
import { editTarget, plain, type EditContext, type EditTarget } from "./inkEditContext";
import { loopOffsets } from "./inkLoopProjection";
import { describe } from "./inkProjection";
import { visualSetup } from "./setup";

/** A float after the current block, or a named value at the caret. */
export type SourceInsertion = {
  readonly packages: readonly string[];
  readonly preamble?: string | undefined;
} & (
  | { readonly display: true; readonly source: string }
  | { readonly display: false; readonly name: string }
);

// Generated floats have one suggested label. Keep the original target and
// every existing reference, including references awaiting their own target.
function labelFloat(source: string, snapshot: LatexEditorSourceSnapshot) {
  const { targets } = latexLabelInventory(source);
  if (!targets.length) return source;
  const target = targets[0]!;
  const { key, from, to } = target;
  if (targets.length > 1 || source.slice(from, to) !== key) return null;
  const taken = new Set<string>();
  for (const text of new Set([snapshot.source, snapshot.setupSource])) {
    const inventory = latexLabelInventory(text);
    for (const label of inventory.targets) taken.add(label.key);
    for (const missing of inventory.unresolved) taken.add(missing);
  }
  if (!taken.has(key)) return source;
  if (target.uses) return null;
  let suffix = 2;
  while (taken.has(`${key}-${suffix}`)) suffix++;
  return source.slice(0, to) + `-${suffix}` + source.slice(to);
}

// A minimal diff can slide across equal whitespace into the next cell. Count from
// the end so setup changes before the body do not move the target.
function valueTarget(
  edit: EditContext,
  { current, i, k }: EditTarget,
  name: string,
  { start, end, replacement }: LatexSourceEdit["patches"][number],
  trailing: number,
) {
  const caretTail = edit.snapshot.source.length - end + trailing;
  const at = edit.start(i);
  const text = current.source.slice(0, start - at) + replacement + current.source.slice(end - at);
  const offset = start - at + replacement.length - trailing;
  // Check the actual values file. A literal listing keeps the command in
  // its text field. A locked wrapper has no field at all. Neither leaves a
  // fresh caret after the value in the same cell.
  function acceptsProjection(after: string, setupSource: string) {
    const setup = visualSetup(setupSource);
    if (
      !Object.hasOwn(setup.math.macros, name) ||
      !after.startsWith(text, after.length - caretTail - offset)
    )
      return false;
    const [block, extra] = compileScientex(text, 0, setup).blocks;
    if (!block || extra || block.source !== text) return false;
    const projected = describe({ ...block, id: current.block.id }, current.gap, {
      ...edit.context,
      setup,
      preamble: setupSource.slice(0, latexPreambleEnd(setupSource)),
    });
    const owner = current.owners[k];
    return projected.ranges.some((start, index) => {
      const field = projected.view.fields[index]!;
      const cell = projected.owners[index];
      return (
        start === offset &&
        !field.math &&
        !field.address &&
        cell?.row === owner?.row &&
        cell?.column === owner?.column
      );
    });
  }
  return { caretTail, acceptsProjection };
}

// Resolve the same source range for a pending picker and its eventual write.
// In particular a float chosen on the title belongs to the first body block.
export function sourceInsertionTarget(
  edit: EditContext,
  place: { point: InkPoint; end: number },
  display: boolean,
) {
  const { blocks, snapshot } = edit;
  const inTitle = display && blocks[place.point.block]?.title;
  const point = inTitle ? bodyPoint(edit) : place.point;
  const target = point && editTarget(blocks, point, inTitle ? 0 : place.end);
  if (!target) return null;
  const { i, k, current, field, p, end } = target;
  // A generated iteration has no independent source. A float after a slide leaves the slide.
  if (loopOffsets.has(current.block) || (display && current.view.slide)) return null;
  const at = edit.start(i);
  let from = at;
  let to = at + (macroOrigins.get(current.block)?.invocation.length ?? current.source.length);
  const append = display && (!plain(current) || !!current.source.trim());
  if (display) {
    if (append) from = to;
  } else {
    const offset = at + current.ranges[k]!;
    if (
      field.math ||
      current.view.listing ||
      macroOrigins.has(current.block) ||
      !snapshot.source.startsWith(field.text, offset)
    )
      return null;
    from = offset + p.caret;
    to = offset + end;
  }
  const affinity = from === at ? ("after" as const) : ("before" as const);
  return { target, at, append, range: { from, to, affinity } };
}

/** Plan root declarations and a body edit together. Neither is published on a refusal. */
export function planSourceInsertion(
  edit: EditContext,
  place: { point: InkPoint; end: number },
  insertion: SourceInsertion,
  paragraphSuffix: (i: number, newline: string) => string,
): { edit: LatexSourceEdit; value: ReturnType<typeof valueTarget> | undefined } | null {
  const location = sourceInsertionTarget(edit, place, insertion.display);
  if (!location) return null;
  const { target, at, range } = location;
  const { i, k, current, field, p } = target;
  const { from, to } = range;
  const { snapshot } = edit;
  const eol = edit.lineEnd(i);
  // Terminate the control word without swallowing spaces. A leading group can
  // become an argument of the enclosing environment (e.g. a frame subtitle).
  if (!insertion.display && !/^[A-Za-z]+$/u.test(insertion.name)) return null;
  const source = insertion.display
    ? labelFloat(insertion.source, snapshot)
    : `\\${insertion.name}{}`;
  if (!source) return null;
  let replacement = source.replace(/\r?\n/gu, eol);
  let trailing = 0;
  if (insertion.display) {
    if (location.append) replacement = eol + eol + replacement + paragraphSuffix(i, eol);
  } else {
    if (/[^\s([{~/-]$/u.test(field.text.slice(0, p.caret))) replacement = " " + replacement;
    const cell = current.owners[k];
    if (cell?.numeric) {
      // A linked result can change from a number to text on the next run.
      // Only a whole-cell replacement can protect it without changing nearby input.
      if (cell.loc.from !== from - at || cell.loc.to !== to - at) return null;
      replacement = "{" + replacement + "}";
      trailing = 1;
    }
    if (!allowsCellEdit(cell, current.source, from - at, to - at, replacement)) return null;
  }
  const body = {
    start: from,
    end: to,
    expected: snapshot.source.slice(from, to),
    replacement,
    insertionAffinity: range.affinity,
  };
  const root = snapshot.rootSource ?? snapshot.source;
  const newline = root.includes("\r\n") ? "\r\n" : "\n";
  let declared = ensureLatexPackages(
    root,
    insertion.packages,
    newline,
    undefined,
    snapshot.setupSource,
  );
  if (insertion.preamble) {
    const before = latexPreambleEnd(declared);
    const lead = before && declared[before - 1] !== "\n" ? newline : "";
    declared =
      declared.slice(0, before) + lead + insertion.preamble + newline + declared.slice(before);
  }
  const value = insertion.display
    ? undefined
    : valueTarget(edit, target, insertion.name, body, trailing);
  if (declared === root) return { edit: { source: snapshot.source, patches: [body] }, value };
  const boundary = latexDocumentBoundary(root);
  if (!boundary) return null;
  const setup = latexOwnedSourcePatch(
    root,
    0,
    boundary.from,
    declared.slice(0, declared.length - root.length + boundary.from),
  );
  if (!setup) return null;
  const plan =
    root === snapshot.source
      ? { source: root, patches: [setup, body] }
      : { source: snapshot.source, patches: [body], root: { source: root, patches: [setup] } };
  return { edit: plan, value };
}
