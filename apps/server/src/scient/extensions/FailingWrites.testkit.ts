// oxlint-disable effecttsgo/node-builtin-import -- Makes one Node filesystem call fail.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";

type FileCall = "rename" | "rm";

/**
 * While `use` runs, `before` sees each `call` of `node:fs/promises` with the path it writes or
 * deletes, and can hold it back or reject it.
 */
export const withFileCalls = <A, E, R>(
  call: FileCall,
  before: (path: string) => Promise<void> | undefined,
  use: Effect.Effect<A, E, R>,
) => {
  const original = NodeFS.promises[call] as (...args: ReadonlyArray<unknown>) => Promise<void>;
  const patch = (next: typeof original) =>
    Effect.sync(() => {
      Object.assign(NodeFS.promises, { [call]: next });
      NodeModule.syncBuiltinESMExports();
    });
  return Effect.acquireUseRelease(
    patch((...args) => {
      const held = before(String(args[call === "rename" ? 1 : 0]));
      return held === undefined ? original(...args) : held.then(() => original(...args));
    }),
    () => use,
    () => patch(original),
  );
};

export const diskFull = () =>
  Promise.reject(Object.assign(new Error("disk full"), { code: "ENOSPC" }));

/**
 * Fails replacements of the file `name` while `use` runs, as on a full disk: all of them, or the
 * `only` ones. The file stays as it was, on every platform. It dies if there was none to fail.
 */
export const withFailingWrites = <A, E, R>(
  name: string,
  use: Effect.Effect<A, E, R>,
  only: (nth: number) => boolean = () => true,
) => {
  let nth = 0;
  let failed = 0;
  return withFileCalls(
    "rename",
    (path) => {
      if (NodePath.basename(path) !== name || !only((nth += 1))) return undefined;
      failed += 1;
      return diskFull();
    },
    use,
  ).pipe(
    Effect.ensuring(
      Effect.suspend(() =>
        failed === 0 ? Effect.die(new Error(`No write of ${name} was made to fail.`)) : Effect.void,
      ),
    ),
  );
};
