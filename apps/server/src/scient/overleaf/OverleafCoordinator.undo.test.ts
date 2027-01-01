// oxlint-disable effecttsgo/node-builtin-import -- Real folders, Git and native publication.
/** Undo of an accepted send puts back Overleaf's earlier bytes as a recorded
 * local intent that never publishes; an ordinary sync then sends it. Real
 * folders, private repository and applier. */
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import {
  CONNECTION,
  hasPrivateFoldersAndIdentity,
  read,
  run,
  world,
  write,
} from "./OverleafCoordinator.testkit.ts";

type World = Effect.Success<ReturnType<typeof world>>;

/** Prepares a review that sends `selected` new files too, and confirms it as offered. */
const syncSelecting = (w: World, requestId: string, selected: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const prepared = yield* w.coordinator.prepare({
      connectionId: CONNECTION,
      selections: { selectedAdditions: selected, collisionPaths: [], choices: new Map() },
    });
    if (prepared._tag !== "review") return yield* Effect.die(prepared);
    return yield* w.coordinator.confirm({
      connectionId: CONNECTION,
      requestId,
      reviewId: prepared.review.id,
      digest: prepared.review.digest,
      acknowledgements: prepared.review.binding.acknowledgements,
    });
  });

const remove = (folder: string, path: string) =>
  Effect.promise(() => NodeFSP.rm(NodePath.join(folder, path)));

const undo = (w: World, attemptNumber: number, requestId = "undo-1") =>
  w.coordinator.undo({ connectionId: CONNECTION, requestId, attemptNumber });

const pinned = (w: World, attemptNumber: number) =>
  Effect.forEach(["parent", "candidate"], (side) =>
    w.repos.readRef({ repo: w.repo, name: `attempt/${attemptNumber}/${side}` }),
  );

/** One accepted send of `main.tex` and `other.tex`, on a scripted Overleaf. */
const sentTwoFiles = (options: Pick<Parameters<typeof world>[0], "at"> = {}) =>
  Effect.gen(function* () {
    const w = yield* world({
      synced: { "main.tex": "A", "other.tex": "O", "third.tex": "T" },
      remote: { "main.tex": "A", "other.tex": "O", "third.tex": "T" },
      ...options,
    });
    yield* write(w.folder, { "main.tex": "A2", "other.tex": "O2", "third.tex": "T2" });
    expect(yield* w.sync("send-1")).toMatchObject({
      publication: { _tag: "accepted", attemptNumber: 1 },
    });
    return w;
  });

describe.skipIf(!hasPrivateFoldersAndIdentity)("OverleafCoordinator, undo", () => {
  it.live("undoes a send that changed, added, deleted and renamed files; a sync sends it", () =>
    run(
      Effect.gen(function* () {
        const original = {
          "main.tex": "A",
          "old.tex": "chapter text that moves, long enough to be found as a rename\n",
          "gone.tex": "G",
          "keep.tex": "K",
        };
        const w = yield* world({ overleaf: "git", synced: original, remote: original });
        yield* write(w.folder, {
          "main.tex": "A, edited here",
          "new.tex": original["old.tex"],
          "added.tex": "N",
        });
        yield* remove(w.folder, "old.tex");
        yield* remove(w.folder, "gone.tex");
        expect(yield* syncSelecting(w, "send-1", ["added.tex", "new.tex"])).toMatchObject({
          publication: { _tag: "accepted", attemptNumber: 1 },
        });
        expect((yield* w.overleafNow).contents).toEqual({
          "main.tex": "A, edited here",
          "new.tex": original["old.tex"],
          "added.tex": "N",
          "keep.tex": "K",
        });
        const before = yield* w.connection;

        expect(yield* undo(w, 1)).toEqual({
          _tag: "undone",
          restored: ["main.tex"],
          removed: ["added.tex", "new.tex"],
          recreated: ["gone.tex", "old.tex"],
          skipped: [],
          adopted: expect.objectContaining({ outcome: "complete", interrupted: [] }),
        });
        for (const [path, content] of Object.entries(original))
          expect(yield* read(w.folder, path)).toBe(content);
        expect(yield* read(w.folder, "new.tex")).toBeNull();
        expect(yield* read(w.folder, "added.tex")).toBeNull();
        // A local change only: the base stays, nothing was sent, and every file it
        // displaced is kept, never released automatically.
        const after = yield* w.connection;
        expect(after.base).toEqual(before.base);
        expect(after.activeApply).toBeNull();
        expect(w.pushes).toHaveLength(1);
        expect(
          after.retention.copies
            .filter((copy) => copy.state === "kept")
            .map((copy) => copy.relativePath)
            .sort(),
        ).toEqual(["added.tex", "main.tex", "new.tex"]);

        // The ordinary sync sends the undo, and Overleaf has its earlier content again.
        expect(yield* w.sync("request-2")).toMatchObject({
          publication: { _tag: "accepted", attemptNumber: 2 },
        });
        expect((yield* w.overleafNow).contents).toEqual(original);
        expect(w.pushes).toHaveLength(2);
      }),
    ),
  );

  it.live("leaves a file edited since the send alone, and reports one already put back", () =>
    run(
      Effect.gen(function* () {
        const w = yield* sentTwoFiles();
        yield* write(w.folder, { "main.tex": "A3, edited since", "third.tex": "T" });
        expect(yield* undo(w, 1)).toMatchObject({
          _tag: "undone",
          restored: ["other.tex"],
          removed: [],
          recreated: [],
          skipped: [
            { path: "main.tex", reason: "changed" },
            { path: "third.tex", reason: "already-undone" },
          ],
          adopted: { outcome: "complete" },
        });
        expect(yield* read(w.folder, "main.tex")).toBe("A3, edited since");
        expect(yield* read(w.folder, "other.tex")).toBe("O");
        expect(yield* read(w.folder, "third.tex")).toBe("T");
      }),
    ),
  );

  it.live("leaves a deleted file's name alone when another spelling of it is there now", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          synced: { "main.tex": "A", "Figure.tex": "F" },
          remote: { "main.tex": "A", "Figure.tex": "F" },
        });
        yield* remove(w.folder, "Figure.tex");
        yield* write(w.folder, { "main.tex": "A2" });
        expect(yield* w.sync("send-1")).toMatchObject({ publication: { _tag: "accepted" } });
        // Recreating Figure.tex would write over figure.tex on a disk that ignores case.
        yield* write(w.folder, { "figure.tex": "newer, not synced" });
        expect(yield* undo(w, 1)).toMatchObject({
          restored: ["main.tex"],
          recreated: [],
          skipped: [{ path: "Figure.tex", reason: "name-clash" }],
        });
        expect(yield* read(w.folder, "figure.tex")).toBe("newer, not synced");
        expect(yield* read(w.folder, "main.tex")).toBe("A");
      }),
    ),
  );

  it.live("returns the receipt for a repeated request and applies once", () =>
    run(
      Effect.gen(function* () {
        const w = yield* sentTwoFiles();
        expect(yield* undo(w, 1)).toMatchObject({
          _tag: "undone",
          adopted: { outcome: "complete" },
        });
        // Edited again after the undo: a repeat must not put the earlier version back.
        yield* write(w.folder, { "main.tex": "edited after the undo" });
        const before = yield* w.connection;
        expect(yield* undo(w, 1)).toMatchObject({
          _tag: "duplicate",
          receipt: { kind: "undo", status: "completed", resultCategory: "undone-complete" },
        });
        expect((yield* w.connection).revision).toBe(before.revision);
        expect(yield* read(w.folder, "main.tex")).toBe("edited after the undo");
      }),
    ),
  );

  it.live("recovers an undo interrupted after the applier ran, once", () => {
    let crash = false;
    return run(
      Effect.gen(function* () {
        const w = yield* sentTwoFiles({
          at: (point) =>
            crash && point === "applied" ? Effect.die(new Error("process died")) : Effect.void,
        });
        const before = yield* w.connection;
        crash = true;
        expect(Exit.isFailure(yield* Effect.exit(undo(w, 1)))).toBe(true);
        crash = false;
        expect((yield* w.connection).activeApply).toMatchObject({
          kind: "sync-undo",
          undoneAttempt: 1,
        });
        // While it is pending, the attempt and its pins stay.
        expect((yield* pinned(w, 1)).every((oid) => oid !== null)).toBe(true);
        expect(yield* w.coordinator.recover({ connectionId: CONNECTION })).toMatchObject({
          _tag: "recovered",
          adopted: { outcome: "complete" },
        });
        const after = yield* w.connection;
        expect(after.activeApply).toBeNull();
        expect(after.base).toEqual(before.base);
        expect(yield* read(w.folder, "main.tex")).toBe("A");
        expect(yield* read(w.folder, "other.tex")).toBe("O");
        const kept = after.retention.copies.filter((copy) => copy.state === "kept").length;
        expect(kept).toBe(3);
        // Nothing is left to recover, the retried request returns its receipt, and a
        // new request finds everything already put back: it is applied once.
        expect(yield* w.coordinator.recover({ connectionId: CONNECTION })).toMatchObject({
          _tag: "none",
        });
        expect(yield* undo(w, 1)).toMatchObject({
          _tag: "duplicate",
          receipt: { status: "running" },
        });
        expect(yield* undo(w, 1, "undo-2")).toMatchObject({
          _tag: "undone",
          restored: [],
          adopted: null,
          skipped: [
            { path: "main.tex", reason: "already-undone" },
            { path: "other.tex", reason: "already-undone" },
            { path: "third.tex", reason: "already-undone" },
          ],
        });
        const last = yield* w.connection;
        expect(last.retention.copies.filter((copy) => copy.state === "kept")).toHaveLength(kept);
      }),
    );
  });

  it.live("never writes a file kept only on this computer, recorded or asked for", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          synced: { "main.tex": "A", "keep.tex": "K", "other.tex": "O" },
          remote: { "main.tex": "A", "keep.tex": "K", "other.tex": "O" },
        });
        yield* write(w.folder, { "main.tex": "B", "other.tex": "O2" });
        expect(yield* w.sync("send-1")).toMatchObject({ publication: { _tag: "accepted" } });
        yield* remove(w.folder, "main.tex");
        expect(yield* w.sync("send-2")).toMatchObject({ publication: { _tag: "accepted" } });
        // Written again with the first send's bytes and left unsent, as a sync records an
        // addition left unchecked: local-only.
        yield* write(w.folder, { "main.tex": "B" });
        const deleted = yield* w.connection;
        yield* w.store.replaceConnection({
          expectedRevision: deleted.revision,
          next: {
            ...deleted,
            revision: deleted.revision + 1,
            localOnlyPaths: [...deleted.localOnlyPaths, "main.tex"],
          },
        });
        // Asked for with the request, for a path the sync still manages: nothing written.
        expect(
          yield* w.coordinator.undo({
            connectionId: CONNECTION,
            requestId: "undo-1",
            attemptNumber: 1,
            keepOnlyHere: ["other.tex"],
          }),
        ).toMatchObject({
          restored: [],
          skipped: [
            { path: "main.tex", reason: "kept-only-here" },
            { path: "other.tex", reason: "kept-only-here" },
          ],
          adopted: null,
        });
        expect(yield* read(w.folder, "other.tex")).toBe("O2");
        // Recorded local-only: other.tex goes back, main.tex is never written.
        expect(yield* undo(w, 1, "undo-2")).toMatchObject({
          restored: ["other.tex"],
          skipped: [{ path: "main.tex", reason: "kept-only-here" }],
          adopted: { outcome: "complete" },
        });
        expect(yield* read(w.folder, "other.tex")).toBe("O");
        expect(yield* read(w.folder, "main.tex")).toBe("B");
        const after = yield* w.connection;
        expect(after.localOnlyPaths).toContain("main.tex");
        expect(after.managedPaths).not.toContain("main.tex");
        expect(after.base).toEqual(deleted.base);
      }),
    ),
  );
});
