// @effect-diagnostics nodeBuiltinImport:off -- Real folders, Git and native publication.
/**
 * A link whose physical folder is emptied never empties its Overleaf project.
 * OverleafSync.folders.test.ts holds deletion and return; both run in the Overleaf
 * Windows and macOS jobs, split so those jobs can run them side by side.
 */
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { hasPrivateFoldersAndIdentity } from "./OverleafCoordinator.testkit.ts";
import {
  linkedPaper as linked,
  overleafSyncWorld as world,
  PROJECT,
  runOverleafSync as run,
  write,
} from "./OverleafSync.testkit.ts";

describe.skipIf(!hasPrivateFoldersAndIdentity)("a link and its folder", () => {
  it.live("never deletes everything on Overleaf because a folder was emptied", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: { [PROJECT]: { "main.tex": "A", "refs.bib": "B" } },
        });
        const id = yield* linked(w);
        const folder = NodePath.join(w.main, "paper");
        for (const name of ["main.tex", "refs.bib"])
          yield* Effect.promise(() => NodeFSP.rm(NodePath.join(folder, name)));
        expect(
          yield* w.service.sync({ caller: w.at(w.main), connectionId: id, requestId: "s2" }),
        ).toMatchObject({ _tag: "refused", refusal: { reason: "would-empty-overleaf" } });
        expect(yield* w.overleafNow(PROJECT)).toEqual({ "main.tex": "A", "refs.bib": "B" });
      }),
    ),
  );

  it.live("isn't fooled by a stray file left in an emptied folder", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: { [PROJECT]: { "main.tex": "A", "refs.bib": "B" } },
        });
        const id = yield* linked(w);
        const folder = NodePath.join(w.main, "paper");
        for (const name of ["main.tex", "refs.bib"])
          yield* Effect.promise(() => NodeFSP.rm(NodePath.join(folder, name)));
        yield* write(folder, { "desktop.ini": "[.ShellClassInfo]" });
        expect(
          yield* w.service.sync({ caller: w.at(w.main), connectionId: id, requestId: "s2" }),
        ).toMatchObject({ _tag: "refused", refusal: { reason: "would-empty-overleaf" } });
        expect(yield* w.overleafNow(PROJECT)).toEqual({ "main.tex": "A", "refs.bib": "B" });
      }),
    ),
  );
});
