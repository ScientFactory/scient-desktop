// oxlint-disable effecttsgo/node-builtin-import -- Makes one Node filesystem call fail.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";

/**
 * Fails replacements of the file `name` while `use` runs, as on a full disk: all of them, or the
 * `only` ones. The file stays as it was, on every platform.
 */
export const withFailingWrites = <A, E, R>(
  name: string,
  use: Effect.Effect<A, E, R>,
  only: (nth: number) => boolean = () => true,
) => {
  const { rename } = NodeFS.promises;
  let nth = 0;
  const patch = (next: typeof rename) =>
    Effect.sync(() => {
      NodeFS.promises.rename = next;
      NodeModule.syncBuiltinESMExports();
    });
  return Effect.acquireUseRelease(
    patch((from, to) =>
      NodePath.basename(String(to)) === name && only((nth += 1))
        ? Promise.reject(Object.assign(new Error("disk full"), { code: "ENOSPC" }))
        : rename(from, to),
    ),
    () => use,
    () => patch(rename),
  );
};
