// oxlint-disable effecttsgo/node-builtin-import -- only the OS realpath returns the on-disk spelling.
/**
 * Paths as the filesystem spells them. macOS and Windows match names case-insensitively, and
 * Node's JS realpath (which Effect's `FileSystem.realPath` uses) keeps the spelling it was given,
 * so two spellings of one folder resolve to different strings. The OS realpath returns the
 * on-disk spelling; on a case-sensitive filesystem another spelling is another path.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";

/** The on-disk spelling of an existing path, or null when it cannot be resolved. */
export const onDiskRealPath = (target: string): Effect.Effect<string | null> =>
  Effect.callback<string | null>((resume) => {
    NodeFS.realpath.native(target, (error, resolved) => {
      resume(Effect.succeed(error ? null : resolved));
    });
  });

/** The deepest existing ancestor's on-disk spelling, with the missing rest as given. */
export const onDiskPath = Effect.fnUntraced(function* (target: string) {
  let cursor = NodePath.resolve(target);
  const trailing: Array<string> = [];
  for (;;) {
    const resolved = yield* onDiskRealPath(cursor);
    if (resolved !== null) {
      return trailing.length === 0 ? resolved : NodePath.join(resolved, ...trailing.toReversed());
    }
    const parent = NodePath.dirname(cursor);
    if (parent === cursor) return NodePath.resolve(target);
    trailing.push(NodePath.basename(cursor));
    cursor = parent;
  }
});
