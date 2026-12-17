import {
  latexOwnedSourcePatch,
  type LatexOwnedSourcePatch,
  type LatexSourceEdit,
} from "./latexSourceEditPlan";
import { latexSourceEditLockedRanges, type LatexVisualDocument } from "./latexVisualDocument";

/**
 * Recovered work over `source` as separate edits around the locked source it leaves alone:
 * each locked range the changed part holds exactly once, in order, before and after. Anything
 * else is one edit from the first change to the last.
 */
export function latexRecoveryEdit(
  projection: LatexVisualDocument,
  source: string,
  recovered: string,
): LatexSourceEdit {
  const shorter = Math.min(source.length, recovered.length);
  let start = 0;
  while (start < shorter && source[start] === recovered[start]) start += 1;
  let end = 0;
  while (end < shorter - start && source.at(-1 - end) === recovered.at(-1 - end)) end += 1;
  const was = source.slice(start, source.length - end);
  const now = recovered.slice(start, recovered.length - end);
  const once = (text: string, raw: string) =>
    text.indexOf(raw) >= 0 && text.indexOf(raw) === text.lastIndexOf(raw);
  // Each kept range: where it is in `source`, and where its bytes are in `recovered`.
  const kept: { from: number; to: number; at: number }[] = [];
  const ranges = [...latexSourceEditLockedRanges(projection, source)].sort(
    (a, b) => a.from - b.from,
  );
  for (const range of ranges) {
    const last = kept.at(-1);
    if (
      !range.raw ||
      range.from < (last?.to ?? start) ||
      range.to > source.length - end ||
      !once(was, range.raw) ||
      !once(now, range.raw)
    )
      continue;
    const at = start + now.indexOf(range.raw);
    if (at < (last ? last.at + (last.to - last.from) : start)) continue;
    kept.push({ from: range.from, to: range.to, at });
  }
  // An edit between each kept range and the next, from the source and recovered text there.
  const patches: LatexOwnedSourcePatch[] = [];
  let from = start;
  let at = start;
  for (const range of [
    ...kept,
    { from: source.length - end, to: source.length, at: recovered.length - end },
  ]) {
    const patch = latexOwnedSourcePatch(source, from, range.from, recovered.slice(at, range.at));
    if (patch) patches.push(patch);
    from = range.to;
    at = range.at + range.to - range.from;
  }
  return { source, patches };
}
