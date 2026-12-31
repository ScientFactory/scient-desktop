/**
 * Bounded, read-only discovery of native Claude skill files through the Effect file system, so
 * discovery stays interruptible and follows the file system the caller provides.
 */
import { directoryCandidateNames } from "@t3tools/shared/directoryEntries";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";

const MAX_DEPTH = 8;
const MAX_DIRECTORIES = 2000;

/** Add nested skill folders without following links outside the root or into plugin trees. */
export const claudeSkillEntries = Effect.fn("claudeSkillEntries")(function* (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  root: string,
  personal: boolean,
  entries: ReadonlyArray<string>,
) {
  // Direct links use T3's lookup. Only the extra recursive search is bounded.
  const result = entries.filter((name) => !personal || name !== "synced");
  if (!result.length) return result;
  const resolved = yield* fileSystem.realPath(root).pipe(Effect.option);
  if (Option.isNone(resolved)) return result;
  const realRoot = resolved.value;
  const visited = new Set([realRoot]);
  const pending = result
    .filter((name) => !name.startsWith("."))
    .sort()
    .map((relative) => ({ relative, depth: 1 }));
  let steps = 0;
  while (pending.length > 0 && visited.size < MAX_DIRECTORIES && steps++ < MAX_DIRECTORIES * 4) {
    const { relative, depth } = pending.shift()!;
    const directory = path.join(root, relative);
    const real = yield* fileSystem.realPath(directory).pipe(Effect.option);
    if (Option.isNone(real) || visited.has(real.value)) continue;
    const fromRoot = path.relative(realRoot, real.value);
    if (fromRoot === ".." || fromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(fromRoot))
      continue;
    visited.add(real.value);
    if (
      yield* fileSystem
        .exists(path.join(directory, "SKILL.md"))
        .pipe(Effect.orElseSucceed(() => false))
    ) {
      if (depth > 1) result.push(relative);
      continue;
    }
    // Claude decides which plugins to load. Never expose their children a second time.
    if (
      personal &&
      depth === 1 &&
      (yield* fileSystem
        .exists(path.join(directory, ".claude-plugin", "plugin.json"))
        .pipe(Effect.orElseSucceed(() => false)))
    )
      continue;
    if (depth >= MAX_DEPTH) continue;
    const names = yield* fileSystem.readDirectoryEntries(directory).pipe(
      Effect.map(directoryCandidateNames),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    );
    for (const name of [...names].sort()) {
      if (!name.startsWith("."))
        pending.push({ relative: path.join(relative, name), depth: depth + 1 });
    }
  }
  return result;
});
