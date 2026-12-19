// oxlint-disable effecttsgo/node-builtin-import -- Real folders, Git and native publication.
/**
 * The coordinator's local half on real folders, a real private repository, the
 * real applier and a scripted Overleaf. A throwing hook stands in for a crash
 * between the coordinator's durable steps: nothing at this level compensates.
 */
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import {
  hasPrivateFoldersAndIdentity,
  CONNECTION,
  firstKept,
  read,
  revision,
  run,
  world,
  write,
} from "./OverleafCoordinator.testkit.ts";

describe.skipIf(!hasPrivateFoldersAndIdentity)("OverleafCoordinator, local half", () => {
  it.live("applies a confirmed review and adopts the result once", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          synced: { "main.tex": "A", "other.tex": "O" },
          remote: { "main.tex": "B", "other.tex": "O" },
        });
        const before = yield* w.connection;
        const prepared = yield* w.coordinator.prepare({ connectionId: CONNECTION });
        if (prepared._tag !== "review") return yield* Effect.die(prepared);
        const request = {
          connectionId: CONNECTION,
          requestId: "request-1",
          reviewId: prepared.review.id,
          digest: prepared.review.digest,
          acknowledgements: prepared.review.binding.acknowledgements,
        };
        const confirmed = yield* w.coordinator.confirm(request);
        expect(confirmed).toMatchObject({ _tag: "applied", adopted: { outcome: "complete" } });
        expect(yield* read(w.folder, "main.tex")).toBe("B");
        const after = yield* w.connection;
        expect(after.activeApply).toBeNull();
        expect(after.base.generation).toBe(before.base.generation + 1);
        expect(after.priorBases[0]).toEqual(before.base);
        expect(after.completedSyncCount).toBe(before.completedSyncCount + 1);
        expect(after.localSnapshots).toHaveLength(1);
        expect(after.retention.copies).toMatchObject([
          { relativePath: "main.tex", state: "releasable" },
        ]);
        // The new base is pinned; the finished apply's intent pin is gone.
        expect(
          yield* w.repos.readRef({ repo: w.repo, name: `base/${after.base.generation}/tree` }),
        ).toBe(after.base.tree);
        if (confirmed._tag !== "applied") return;
        expect(
          yield* w.repos.readRef({
            repo: w.repo,
            name: `apply/${confirmed.adopted.applyId}/target`,
          }),
        ).toBeNull();
        // The same request again returns its receipt and changes nothing; the same ID
        // for a different request is refused.
        expect(yield* w.coordinator.confirm(request)).toMatchObject({
          _tag: "duplicate",
          receipt: { status: "completed", resultCategory: "applied-complete-none" },
        });
        expect(
          String(yield* Effect.exit(w.coordinator.confirm({ ...request, digest: "other" }))),
        ).toContain("OverleafRequestReusedError");
        expect((yield* w.connection).revision).toBe(after.revision);
      }),
    ),
  );

  it.live("recovers an apply interrupted after the applier ran, adopting it once", () => {
    let crash = true;
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          synced: { "main.tex": "A" },
          remote: { "main.tex": "B" },
          at: (point) =>
            crash && point === "applied" ? Effect.die(new Error("process died")) : Effect.void,
        });
        const before = yield* w.connection;
        expect(Exit.isFailure(yield* Effect.exit(w.sync()))).toBe(true);
        expect(yield* read(w.folder, "main.tex")).toBe("B");
        expect((yield* w.connection).activeApply).not.toBeNull();
        crash = false;
        const recovered = yield* w.coordinator.recover({ connectionId: CONNECTION });
        expect(recovered).toMatchObject({ _tag: "recovered", adopted: { outcome: "complete" } });
        const after = yield* w.connection;
        expect(after.activeApply).toBeNull();
        expect(after.base.generation).toBe(before.base.generation + 1);
        expect(yield* w.coordinator.recover({ connectionId: CONNECTION })).toEqual({
          _tag: "none",
          attempts: { accepted: [], unresolved: [] },
        });
        expect((yield* w.connection).base.generation).toBe(after.base.generation);
      }),
    );
  });

  it.live("clears an apply linked just before a crash, with nothing written", () => {
    let crash = true;
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          synced: { "main.tex": "A" },
          remote: { "main.tex": "B" },
          at: (point) =>
            crash && point === "linked" ? Effect.die(new Error("process died")) : Effect.void,
        });
        const before = yield* w.connection;
        expect(Exit.isFailure(yield* Effect.exit(w.sync()))).toBe(true);
        expect((yield* w.connection).activeApply).not.toBeNull();
        crash = false;
        expect(yield* w.coordinator.recover({ connectionId: CONNECTION })).toMatchObject({
          _tag: "recovered",
          adopted: { outcome: "replan" },
        });
        const after = yield* w.connection;
        expect(after.activeApply).toBeNull();
        expect(after.base).toEqual(before.base);
        expect(yield* read(w.folder, "main.tex")).toBe("A");
        // A new review applies normally afterwards.
        expect(yield* w.sync("request-2")).toMatchObject({ _tag: "applied" });
        expect(yield* read(w.folder, "main.tex")).toBe("B");
      }),
    );
  });

  it.live("refuses a bulk change when inline recovery finds structural copies", () => {
    let crash = true;
    let staging = "";
    let stateRoot = "";
    let folder = "";
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          synced: { "main.tex": "A" },
          remote: { "main.tex": "B" },
          // A source copy of this apply, left in the folder just before a crash: only
          // the applier's recovery finds it, so the record read before recovery cannot.
          at: (point) =>
            crash && point === "applied"
              ? Effect.promise(async () => {
                  const intent = (await NodeFSP.readdir(stateRoot, { recursive: true })).find(
                    (path) => path.replaceAll(NodePath.sep, "/").endsWith("/apply.json"),
                  );
                  staging = `.scient-overleaf-apply-${NodePath.basename(NodePath.dirname(intent!))}-held-source`;
                  await NodeFSP.writeFile(NodePath.join(folder, staging), "the only copy");
                }).pipe(Effect.andThen(Effect.die(new Error("process died"))))
              : Effect.void,
        });
        stateRoot = w.stateRoot;
        folder = w.folder;
        expect(Exit.isFailure(yield* Effect.exit(w.sync()))).toBe(true);
        crash = false;
        let mutated = false;
        const refused = yield* Effect.exit(
          w.barrier.bulk(
            w.checkout,
            Effect.sync(() => {
              mutated = true;
            }),
          ),
        );
        expect(String(refused)).toContain("CheckoutRecoveryRequiredError");
        expect(mutated).toBe(false);
        const after = yield* w.connection;
        expect(after.activeApply).toBeNull();
        expect(after.stagingPaths).toEqual([staging]);
        expect(yield* read(w.folder, staging)).toBe("the only copy");
      }),
    );
  });

  it.live("keeps a group interrupted partway as a forced conflict for the next review", () => {
    let prepared = 0;
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          synced: { "old.tex": "chapter text that moves", "main.tex": "M" },
          remote: { "new.tex": "chapter text that moves", "main.tex": "M" },
          // The rename's second step removes old.tex; it changes just before.
          native: async (point, folder) => {
            if (
              point === (HostProcess.Platform.defaultValue() === "win32" ? "intent" : "prepared") &&
              ++prepared === 2
            )
              await NodeFSP.writeFile(NodePath.join(folder, "old.tex"), "edited meanwhile");
          },
        });
        const confirmed = yield* w.sync();
        expect(confirmed).toMatchObject({ _tag: "applied", adopted: { outcome: "attention" } });
        const after = yield* w.connection;
        expect(after.forcedConflicts).toEqual([["new.tex", "old.tex"]]);
        // Managed paths are the reviewed result's; old.tex stays in the base instead.
        expect(after.managedPaths).toEqual(["main.tex", "new.tex"]);
        expect(after.completedSyncCount).toBe(1);
        expect(yield* read(w.folder, "old.tex")).toBe("edited meanwhile");
        // The next review shows the group as a conflict to decide.
        const next = yield* w.coordinator.prepare({ connectionId: CONNECTION });
        if (next._tag !== "review") return yield* Effect.die(next);
        expect(next.review.conflicts.map((conflict) => [...conflict.paths].sort())).toContainEqual([
          "new.tex",
          "old.tex",
        ]);
      }),
    );
  });

  /** Syncs `main.tex` from A to B, then lists the copy of A that the sync kept. */
  const syncedThenListed = () =>
    Effect.gen(function* () {
      const w = yield* world({
        synced: { "main.tex": "A" },
        remote: { "main.tex": "B" },
      });
      expect(yield* w.sync()).toMatchObject({ _tag: "applied" });
      const [copy] = yield* w.coordinator.keptCopies({ connectionId: CONNECTION });
      return { w, copy: copy! };
    });

  it.live("restores a kept copy, keeping what it replaces and leaving the base", () =>
    run(
      Effect.gen(function* () {
        const { w, copy } = yield* syncedThenListed();
        expect(copy).toMatchObject({ relativePath: "main.tex", state: "releasable" });
        expect(copy.keptRevision).toBe(copy.revision);
        expect(copy.currentRevision).not.toBe(copy.revision);
        const before = yield* w.connection;
        const restored = yield* w.coordinator.restoreKept({
          connectionId: CONNECTION,
          requestId: "restore-1",
          applyId: copy.applyId,
          kept: copy.kept,
          keptRevision: copy.keptRevision!,
          currentRevision: copy.currentRevision,
        });
        expect(restored).toMatchObject({ _tag: "restored", adopted: { outcome: "complete" } });
        expect(yield* read(w.folder, "main.tex")).toBe("A");
        const after = yield* w.connection;
        expect(after.base).toEqual(before.base);
        expect(after.completedSyncCount).toBe(before.completedSyncCount);
        expect(after.activeApply).toBeNull();
        // The file the restore replaced is kept too, never released automatically.
        const listed = yield* w.coordinator.keptCopies({ connectionId: CONNECTION });
        expect(listed.map((entry) => entry.state).sort()).toEqual(["kept", "releasable"]);
        // The restored bytes are a local change for the next review to send.
        const next = yield* w.coordinator.prepare({ connectionId: CONNECTION });
        if (next._tag !== "review") return yield* Effect.die(next);
        expect(next.review.outgoing.map((change) => change.kind)).toEqual(["modified"]);
      }),
    ),
  );

  it.live("refuses a restore when the folder's file changed after listing", () =>
    run(
      Effect.gen(function* () {
        const { w, copy } = yield* syncedThenListed();
        yield* write(w.folder, { "main.tex": "edited after listing" });
        const before = yield* w.connection;
        expect(
          yield* w.coordinator.restoreKept({
            connectionId: CONNECTION,
            requestId: "restore-1",
            applyId: copy.applyId,
            kept: copy.kept,
            keptRevision: copy.keptRevision!,
            currentRevision: copy.currentRevision,
          }),
        ).toEqual({ _tag: "stale" });
        expect(yield* read(w.folder, "main.tex")).toBe("edited after listing");
        expect((yield* w.connection).revision).toBe(before.revision);
      }),
    ),
  );

  it.live("never releases a copy a late writer changed before adoption", () => {
    let stateRoot = "";
    let rewritten = false;
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          synced: { "main.tex": "A" },
          remote: { "main.tex": "B" },
          // After the applier hashed the kept copy, a writer still holding the displaced
          // file rewrites it at the same size, before the coordinator adopts it.
          at: (point) =>
            point !== "applied" || rewritten
              ? Effect.void
              : Effect.promise(async () => {
                  rewritten = true;
                  await NodeFSP.writeFile(await firstKept(stateRoot), "Z");
                }),
        });
        stateRoot = w.stateRoot;
        expect(yield* w.sync()).toMatchObject({
          _tag: "applied",
          adopted: { outcome: "complete" },
        });
        expect(yield* w.coordinator.keptCopies({ connectionId: CONNECTION })).toMatchObject([
          { state: "changed", revision: revision("A"), keptRevision: revision("Z"), unread: false },
        ]);
        // A later sync keeps it changed.
        w.setRemote({ "main.tex": "B", "other.tex": "O" });
        expect(yield* w.sync("request-2")).toMatchObject({ _tag: "applied" });
        expect((yield* w.connection).retention.copies).toMatchObject([{ state: "changed" }]);
      }),
    );
  });
});
