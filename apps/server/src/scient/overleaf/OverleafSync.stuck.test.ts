// @effect-diagnostics nodeBuiltinImport:off -- Real folders, Git and native publication.
/**
 * A link can never trap a person: whatever happened to the project or the folder,
 * it can be seen, unlinked and made again. Field report, Windows, 2026-10-31.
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
  read,
  runOverleafSync as run,
  write,
} from "./OverleafSync.testkit.ts";

describe.skipIf(!hasPrivateFoldersAndIdentity)("a link never traps anyone", () => {
  it.live("keeps working when the project is removed and added again on the same folder", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world();
        const id = yield* linked(w);
        // What the binding store does for the same physical folder under a new project.
        w.bindings.set(w.main, {
          bindingId: "binding-main",
          hostProjectId: "project-readded",
          generation: 2,
        });
        expect(yield* w.service.list(w.at(w.main))).toMatchObject([{ connectionId: id }]);
        expect(yield* w.service.status({ caller: w.at(w.main), connectionId: id })).toMatchObject({
          availability: "ready",
        });
        expect(
          yield* w.service.sync({ caller: w.at(w.main), connectionId: id, requestId: "s2" }),
        ).toMatchObject({ _tag: "synced" });
      }),
    ),
  );

  it.live("can always be unlinked after the project changed", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world();
        const id = yield* linked(w);
        w.bindings.set(w.main, {
          bindingId: "binding-main",
          hostProjectId: "project-readded",
          generation: 2,
        });
        expect(
          yield* w.service.disconnect({ caller: w.at(w.main), connectionId: id, requestId: "d1" }),
        ).toMatchObject({ _tag: "done", connection: { state: "archived" } });
      }),
    ),
  );

  it.live("says when Overleaf holds changes, by asking Overleaf", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world();
        const id = yield* linked(w);
        const asked = w.service.remoteState({ caller: w.at(w.main), connectionId: id });
        expect(yield* asked).toEqual({ state: "same" });
        yield* w.collaborate(PROJECT, { "main.tex": "edited on Overleaf" });
        expect(yield* asked).toEqual({ state: "changed" });
        // Asking changes nothing here: the folder waits for a sync.
        expect(yield* read(NodePath.join(w.main, "paper"), "main.tex")).toBe("from Overleaf");
        yield* w.service.sync({ caller: w.at(w.main), connectionId: id, requestId: "s2" });
        expect(yield* asked).toEqual({ state: "same" });
      }),
    ),
  );

  it.live("sends a project whose every file was moved and rewritten", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: { [PROJECT]: { "main.tex": "A", "refs.bib": "B" } },
        });
        const id = yield* linked(w);
        const folder = NodePath.join(w.main, "paper");
        for (const name of ["main.tex", "refs.bib"])
          yield* Effect.promise(() => NodeFSP.rm(NodePath.join(folder, name)));
        yield* write(folder, { "src/main.tex": "rewritten one", "src/refs.bib": "rewritten two" });
        expect(
          yield* w.service.sync({ caller: w.at(w.main), connectionId: id, requestId: "s2" }),
        ).toMatchObject({ _tag: "synced" });
        expect(yield* w.overleafNow(PROJECT)).toEqual({
          "src/main.tex": "rewritten one",
          "src/refs.bib": "rewritten two",
        });
      }),
    ),
  );
});
