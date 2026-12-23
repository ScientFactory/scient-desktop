import { latexPackageInventory } from "../latexPackages";
import {
  latexOwnedSourcePatch,
  type LatexEditorSourceSnapshot,
  type LatexVisualEditOutcome,
  type LatexVisualEditRequest,
} from "../latexSourceEditPlan";
import type { LatexVisualDocument } from "../latexVisualDocument";
import { displayEnd, parseLine, type InkNode } from "./parse";

function singleFile(snapshot: LatexEditorSourceSnapshot) {
  return (
    !!snapshot.id &&
    snapshot.setupSource === snapshot.source &&
    (snapshot.rootSource == null || snapshot.rootSource === snapshot.source)
  );
}

// A compiler paragraph can still contain protected commands. Only a literal
// run can authorize a change, never the spelling behind a rendered symbol.
function permits(text: string, from: number, to: number, change: string): boolean {
  let found = false;
  function visit(node: InkNode): boolean {
    switch (node.kind) {
      case "symbol":
        return true;
      case "row":
        return node.items.every(visit);
      case "frac":
        return visit(node.top) && visit(node.bottom);
      case "root":
        return visit(node.body);
      case "grid":
        return node.rows.every((row) => row.every(visit));
      case "script":
        return visit(node.base) && (!node.sup || visit(node.sup)) && (!node.sub || visit(node.sub));
      case "run":
        if (!node.math && /[\\{}$%&#_^~]/u.test(node.text)) return false;
        if (from >= node.from && to <= node.to && (!node.math || /^\d*$/u.test(change))) {
          found = true;
        }
        return true;
    }
  }
  return visit(parseLine(text)) && found;
}

export function bindInk(
  snapshot: LatexEditorSourceSnapshot,
  projection: LatexVisualDocument,
  submit: (request: LatexVisualEditRequest) => LatexVisualEditOutcome,
) {
  const stale = "The source or its setup changed. Reopen before editing.";
  const protectedRange = "Use the standard editor for this source range.";
  let current = snapshot;
  let valid =
    singleFile(snapshot) &&
    !projection.generated &&
    projection.source === snapshot.source &&
    projection.setup?.math.packages.preamble ===
      latexPackageInventory(snapshot.setupSource).preamble;
  let previousEnd = 0;
  const ranges = projection.blocks.map((block) => {
    const { from, to, node } = block;
    if (
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(to) ||
      from < previousEnd ||
      to < from ||
      to > snapshot.source.length ||
      block.source !== snapshot.source.slice(from, to)
    ) {
      valid = false;
    }
    previousEnd = to;
    return {
      from,
      to,
      editable:
        block.editable &&
        !node.attrs?.lockedSource &&
        (node.type === "paragraph" || node.type === "latexDisplayMath"),
    };
  });

  function apply(start: number, expected: string, replacement: string): string | null {
    const { source } = current;
    const end = start + expected.length;
    if (
      !valid ||
      !Number.isSafeInteger(start) ||
      start < 0 ||
      end > source.length ||
      (start !== 0 && source[start - 1] !== "\n") ||
      (end !== source.length && source[end] !== "\n") ||
      source.slice(start, end) !== expected
    )
      return stale;
    if (expected.includes("\n")) {
      const close = displayEnd(expected);
      if (
        !close ||
        !expected.trimEnd().endsWith(close) ||
        expected.indexOf(close) !== expected.trimEnd().length - close.length
      ) {
        return protectedRange;
      }
    }
    const patch = latexOwnedSourcePatch(source, start, end, replacement);
    if (!patch) return null;
    // Introducing a blank line changes paragraph boundaries and invalidates
    // the projection's permission range. Leave structural changes to Source.
    if (replacement.split("\n").some((line, i) => !line.trim() && expected.split("\n")[i]?.trim()))
      return protectedRange;
    if (
      patch.expected === undefined ||
      /[\\{}$%&#_^~\r\n]/u.test(patch.expected + patch.replacement) ||
      /[\uD800-\uDFFF]/u.test(replacement)
    )
      return protectedRange;
    const owners = ranges.filter((range) => patch.start >= range.from && patch.end <= range.to);
    const owner = owners[0];
    if (owners.length !== 1 || !owner?.editable) return protectedRange;

    const before = source.slice(owner.from, owner.to);
    const from = patch.start - owner.from;
    const to = patch.end - owner.from;
    const after = before.slice(0, from) + patch.replacement + before.slice(to);
    if (
      !after.trim() ||
      !permits(before, from, to, patch.expected) ||
      !permits(after, from, from + patch.replacement.length, patch.replacement)
    ) {
      return protectedRange;
    }
    const next = source.slice(0, start) + replacement + source.slice(end);
    const outcome = submit({ snapshot: current, edit: { source, patches: [patch] } });
    if (!outcome.accepted) return outcome.reason;
    if (
      outcome.snapshot.source !== next ||
      outcome.snapshot.id === current.id ||
      !singleFile(outcome.snapshot)
    ) {
      valid = false;
      return stale;
    }
    const delta = replacement.length - expected.length;
    owner.to += delta;
    for (let i = ranges.indexOf(owner) + 1; i < ranges.length; i++) {
      ranges[i]!.from += delta;
      ranges[i]!.to += delta;
    }
    current = outcome.snapshot;
    return null;
  }
  return { current: () => current, apply };
}
