import { isUncPath, isWindowsDrivePath, normalizeProjectPathForComparison } from "./path.ts";

/**
 * A worktree path as a comparison key. A POSIX name keeps its edge whitespace: `/repo/feature `
 * and `/repo/feature` are different folders. Windows drive and UNC paths keep the shared
 * normalization, since Windows drops trailing spaces from names itself.
 */
function worktreePathComparisonKey(value: string): string {
  const trimmed = value.trim();
  if (isWindowsDrivePath(trimmed) || isUncPath(trimmed)) {
    return normalizeProjectPathForComparison(value);
  }
  if (value === "/") return value;
  const withoutSeparators = value.replace(/\/+$/, "");
  return withoutSeparators.length === 0 ? value : withoutSeparators;
}

/**
 * Whether `target` is the worktree `root` or a path inside it. Removal force-deletes `root`,
 * so unlike `isSameOrInsideProjectPath` this never trims a POSIX name.
 */
export function isSameOrInsideWorktreePath(root: string, target: string): boolean {
  const rootKey = worktreePathComparisonKey(root);
  const targetKey = worktreePathComparisonKey(target);
  if (targetKey === rootKey) return true;
  const separator = isWindowsDrivePath(rootKey) || isUncPath(rootKey) ? "\\" : "/";
  return targetKey.startsWith(rootKey.endsWith(separator) ? rootKey : `${rootKey}${separator}`);
}
