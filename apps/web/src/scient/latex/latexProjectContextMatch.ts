import type { VisualProjectContext } from "./latexProjectContext";
import type { VisualProjectDocument, VisualProjectFile } from "./latexProjectVisual";

interface Context {
  document: VisualProjectDocument | null;
  context: VisualProjectContext | null;
  files: ReadonlyMap<string, VisualProjectFile>;
}

function ordered(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

// Equal assembled text need not mean equal bindings. Author file identities
// and same-directory rename continuity are checked by keepsEditorSnapshot.
// Only compare occurrence structure and the extra declaration dependencies here.
export function sameLatexProjectContext(before: Context, after: Context) {
  const a = before.document,
    b = after.document,
    x = before.context,
    y = after.context;
  if (!a || !b || !x || !y) return a === b && x === y;
  if (
    x.setupSource !== y.setupSource ||
    x.uncertain !== y.uncertain ||
    x.changesIncludes !== y.changesIncludes ||
    !ordered(x.paths, y.paths) ||
    !ordered(x.absent, y.absent) ||
    !ordered(x.missing, y.missing) ||
    !ordered(x.owned, y.owned) ||
    !ordered(a.absent, b.absent) ||
    !ordered(a.missing, b.missing) ||
    a.incomplete !== b.incomplete ||
    a.spans.length !== b.spans.length
  )
    return false;
  for (const path of x.paths) {
    const old = before.files.get(path),
      next = after.files.get(path);
    if (
      old?.revision !== next?.revision ||
      old?.contents !== next?.contents ||
      old?.truncated !== next?.truncated ||
      old?.owner?.documentId !== next?.owner?.documentId ||
      old?.owner?.editVersion !== next?.owner?.editVersion
    )
      return false;
  }
  if (a === b) return true;
  const names = new Map(a.paths.map((path, i) => [path, b.paths[i]]));
  return a.spans.every((s, i) => {
    const t = b.spans[i]!;
    return (
      (s.path === null ? t.path === null : names.get(s.path) === t.path) &&
      s.occurrence === t.occurrence &&
      s.sourceFrom === t.sourceFrom &&
      s.from === t.from &&
      s.to === t.to
    );
  });
}
