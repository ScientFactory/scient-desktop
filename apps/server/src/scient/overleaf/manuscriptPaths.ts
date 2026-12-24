/**
 * Which paths a manuscript tree may contain, and which combinations of paths
 * form a tree at all. Applied to every tree before it is written, merged,
 * published, or applied to the folder, whichever side it came from.
 */

import { overleafNameProblem } from "@t3tools/contracts/scientOverleaf";

import { manuscriptCollisionKey } from "./unicodeCaseFold.ts";

export type ManuscriptPathProblem =
  | "empty"
  | "too-long"
  | "component-too-long"
  | "absolute"
  | "traversal"
  | "reserved"
  | "invalid-on-a-supported-platform";

/** Names that never belong to a connection, wherever they appear in a path. */
const RESERVED_SEGMENTS = new Set([".git", ".scient"]);
/** Why a path cannot be part of a manuscript, or `null` when it can. */
export function manuscriptPathProblem(path: string): ManuscriptPathProblem | null {
  if (path.length === 0) return "empty";
  if (path.length > 4_096) return "too-long";
  if (path.startsWith("/") || path.includes("\\") || /^[A-Za-z]:/u.test(path)) return "absolute";
  const segments = path.split("/");
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") return "traversal";
    if (
      RESERVED_SEGMENTS.has(segment.toLowerCase()) ||
      segment.toLowerCase().startsWith(".scient-overleaf-apply-")
    )
      return "reserved";
    const problem = overleafNameProblem(segment);
    if (problem === "component-too-long") return problem;
    if (problem !== null) return "invalid-on-a-supported-platform";
  }
  return null;
}

export type ManuscriptTreeProblem =
  | { readonly kind: "path"; readonly path: string; readonly problem: ManuscriptPathProblem }
  | { readonly kind: "duplicate"; readonly path: string }
  | { readonly kind: "file-and-folder"; readonly file: string; readonly inside: string }
  | { readonly kind: "case-collision"; readonly first: string; readonly second: string }
  | { readonly kind: "normalization-collision"; readonly first: string; readonly second: string };

/**
 * A set of file paths is a tree only if no path is both a file and a folder
 * and no two paths alias by letter case or canonical Unicode spelling. Git's index plumbing drops an
 * entry silently in the first case, so this is checked before Git sees it.
 */
export function manuscriptTreeProblem(paths: ReadonlyArray<string>): ManuscriptTreeProblem | null {
  const files = new Set<string>();
  const folders = new Map<string, string>();
  const folded = new Map<string, string>();
  for (const path of paths) {
    const problem = manuscriptPathProblem(path);
    if (problem !== null) return { kind: "path", path, problem };
    if (files.has(path)) return { kind: "duplicate", path };
    files.add(path);
    const segments = path.split("/");
    for (let depth = 1; depth < segments.length; depth++) {
      folders.set(segments.slice(0, depth).join("/"), path);
    }
  }
  for (const path of paths) {
    const inside = folders.get(path);
    if (inside !== undefined) return { kind: "file-and-folder", file: path, inside };
  }
  for (const name of [...files, ...folders.keys()]) {
    const normalized = name.normalize("NFC");
    const key = manuscriptCollisionKey(name);
    const earlier = folded.get(key);
    if (earlier !== undefined && earlier !== name) {
      return {
        kind:
          earlier.normalize("NFC") === normalized ? "normalization-collision" : "case-collision",
        first: earlier,
        second: name,
      };
    }
    folded.set(key, name);
  }
  return null;
}
