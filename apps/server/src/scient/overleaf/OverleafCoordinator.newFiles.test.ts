// @effect-diagnostics nodeBuiltinImport:off -- Real folders, Git and native publication.
/** New-file rule: reviews select new files by default, rules skip some without
 * remembering them, and only a deliberate deselection stays local-only; a
 * local-only file can still be sent. Real folders, applier and bare repo. */
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import type { OverleafSelections } from "./OverleafCoordinator.ts";
import {
  CONNECTION,
  hasPrivateFoldersAndIdentity,
  read,
  run,
  world,
  write,
} from "./OverleafCoordinator.testkit.ts";

type World = Effect.Success<ReturnType<typeof world>>;

const prepared = (w: World, selections?: OverleafSelections) =>
  Effect.gen(function* () {
    const result = yield* w.coordinator.prepare({
      connectionId: CONNECTION,
      ...(selections ? { selections } : {}),
    });
    if (result._tag !== "review") return yield* Effect.die(result);
    return result.review;
  });
const confirmed = (w: World, review: Effect.Success<ReturnType<typeof prepared>>) =>
  w.coordinator.confirm({
    connectionId: CONNECTION,
    requestId: "request-1",
    reviewId: review.id,
    digest: review.digest,
    acknowledgements: review.binding.acknowledgements,
  });
const skipped = (review: Effect.Success<ReturnType<typeof prepared>>) =>
  review.additions
    .filter((addition) => !addition.selected)
    .map((addition) => [addition.path, addition.uncheckedReason]);

describe.skipIf(!hasPrivateFoldersAndIdentity)("OverleafCoordinator, new files", () => {
  it.live("sends new files by default and skips the rule's files without remembering them", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "M" },
          remote: { "main.tex": "M" },
        });
        yield* write(w.folder, {
          "fig.tex": "F",
          ".env": "SECRET=1",
          "main.aux": "aux",
          ".cache/x.txt": "x",
          // Below the checkout's top, Scient's own file names are ordinary files.
          "AGENTS.md": "agents",
        });
        const first = yield* prepared(w);
        expect(first.binding.selectedAdditions).toEqual(["AGENTS.md", "fig.tex"]);
        expect(first.binding.newLocalOnly).toEqual([]);
        expect(skipped(first)).toEqual([
          [".cache/x.txt", "hidden"],
          [".env", "hidden"],
          ["main.aux", "build-output"],
        ]);
        expect(yield* confirmed(w, first)).toMatchObject({
          publication: { _tag: "accepted" },
        });
        expect((yield* w.overleafNow).contents).toEqual({
          "main.tex": "M",
          "fig.tex": "F",
          "AGENTS.md": "agents",
        });
        const after = yield* w.connection;
        expect(after.localOnlyPaths).toEqual([]);
        expect([...after.managedPaths].sort()).toEqual(["AGENTS.md", "fig.tex", "main.tex"]);
        // Offered again at the next sync, still skipped by the rule.
        const next = yield* prepared(w);
        expect(next.upToDate).toBe(true);
        expect(skipped(next)).toEqual(skipped(first));
      }),
    ),
  );

  it.live("skips Scient's own project files when the folder is the checkout's top", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          atCheckoutTop: true,
          synced: { "main.tex": "M" },
          remote: { "main.tex": "M" },
        });
        // Another letter case names the same file on a disk that ignores it.
        yield* write(w.folder, { "AGENTS.md": "a", "project.md": "p", "fig.tex": "F" });
        const review = yield* prepared(w);
        expect(review.binding.selectedAdditions).toEqual(["fig.tex"]);
        expect(skipped(review)).toEqual([
          ["AGENTS.md", "scient-project-file"],
          ["project.md", "scient-project-file"],
        ]);
        expect(yield* confirmed(w, review)).toMatchObject({ _tag: "applied" });
        expect((yield* w.connection).localOnlyPaths).toEqual([]);
      }),
    ),
  );

  it.live("remembers a deselected default file, and only that one", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({ synced: { "main.tex": "M" }, remote: { "main.tex": "M" } });
        yield* write(w.folder, { "notes.tex": "mine", "fig.tex": "F", "main.log": "log" });
        const review = yield* prepared(w, {
          selectedAdditions: ["fig.tex"],
          collisionPaths: [],
          choices: new Map(),
        });
        expect(review.binding.newLocalOnly).toEqual(["notes.tex"]);
        expect(yield* confirmed(w, review)).toMatchObject({ _tag: "applied" });
        expect((yield* w.connection).localOnlyPaths).toEqual(["notes.tex"]);
        // Kept here from now on; the build log is judged again and stays an addition.
        const next = yield* prepared(w);
        expect(next.localOnly).toEqual(["notes.tex"]);
        expect(next.binding.selectedAdditions).toEqual([]);
        expect(skipped(next)).toEqual([["main.log", "build-output"]]);
      }),
    ),
  );

  it.live("makes a local-only file sent where Overleaf has one a reviewed collision", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "M" },
          remote: { "main.tex": "M", "notes.tex": "remote" },
          localOnly: { "notes.tex": "" },
        });
        for (const selections of [
          { send: ["notes.tex"], collisionPaths: [], choices: new Map() },
          { sendLocalOnly: ["notes.tex"], collisionPaths: [], choices: new Map() },
        ]) {
          const review = yield* prepared(w, selections);
          expect(review.collisions).toEqual(["notes.tex"]);
          expect(review.confirmable).toBe(false);
          expect(review.conflicts.map((conflict) => conflict.paths)).toEqual([["notes.tex"]]);
        }
        const first = yield* prepared(w, {
          send: ["notes.tex"],
          collisionPaths: [],
          choices: new Map(),
        });
        const chosen = yield* prepared(w, {
          send: ["notes.tex"],
          collisionPaths: first.binding.collisionPaths,
          choices: new Map(first.conflicts.map((conflict) => [conflict.key, "mine" as const])),
        });
        expect(yield* confirmed(w, chosen)).toMatchObject({ publication: { _tag: "accepted" } });
        // Kept mine: the local bytes stay and are what Overleaf now has.
        expect(yield* read(w.folder, "notes.tex")).toBe("");
        expect((yield* w.overleafNow).contents).toEqual({ "main.tex": "M", "notes.tex": "" });
        expect((yield* w.connection).localOnlyPaths).toEqual([]);
      }),
    ),
  );
});
