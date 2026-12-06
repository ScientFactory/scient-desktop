// @effect-diagnostics nodeBuiltinImport:off -- Real folders, Git and native publication.
/**
 * Publication (contract sections 5 and 6, acceptance A03, A07–A09, A12–A15, A31)
 * against a real local bare repository standing in for Overleaf, with real fetch
 * and push, real folders and the real applier. Every test counts pushes.
 */
import * as NodeFSP from "node:fs/promises";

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

const marked = "<<<<<<< mine\nours\n=======\ntheirs\n>>>>>>> theirs\n";

describe.skipIf(!hasPrivateFoldersAndIdentity)("OverleafCoordinator, publication", () => {
  it.live("sends a two-way sync once: the reviewed tree on the fetched head", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A", "other.tex": "O" },
          remote: { "main.tex": "A", "other.tex": "O2" },
        });
        yield* write(w.folder, { "main.tex": "A, edited here" });
        const fetched = yield* w.overleafNow;
        expect(yield* w.sync()).toMatchObject({
          _tag: "applied",
          adopted: { outcome: "complete" },
          publication: { _tag: "accepted", attemptNumber: 1 },
        });
        expect(w.pushes).toHaveLength(1);
        const overleaf = yield* w.overleafNow;
        expect(overleaf.contents).toEqual({ "main.tex": "A, edited here", "other.tex": "O2" });
        const after = yield* w.connection;
        expect(after.attempts).toMatchObject([
          {
            attemptNumber: 1,
            outcome: "accepted",
            evidence: "push-accepted",
            parentCommit: fetched.commit,
            candidateCommit: overleaf.commit,
          },
        ]);
        expect(after.base).toMatchObject({ commit: overleaf.commit, tree: overleaf.tree });
        expect(yield* read(w.folder, "other.tex")).toBe("O2");
        // Nothing left: the next review is up to date and sends nothing.
        const next = yield* w.coordinator.prepare({ connectionId: CONNECTION });
        if (next._tag !== "review") return yield* Effect.die(next);
        expect(next.review.upToDate).toBe(true);
      }),
    ),
  );

  it.live("sends nothing when the folder changed after the apply", () => {
    let folder = "";
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A" },
          remote: { "main.tex": "A" },
          at: (point) =>
            point === "adopted"
              ? write(folder, { "main.tex": "edited after the apply" })
              : Effect.void,
        });
        folder = w.folder;
        yield* write(w.folder, { "main.tex": "A, edited here" });
        expect(yield* w.sync()).toMatchObject({ publication: { _tag: "not-verified" } });
        expect(w.pushes).toHaveLength(0);
        expect((yield* w.connection).attempts).toEqual([]);
        expect((yield* w.overleafNow).contents).toEqual({ "main.tex": "A" });
        // The later edit is the next review's to send.
        const next = yield* w.coordinator.prepare({ connectionId: CONNECTION });
        if (next._tag !== "review") return yield* Effect.die(next);
        expect(next.review.outgoing.map((change) => change.kind)).toEqual(["modified"]);
      }),
    );
  });

  it.live("keeps unresolved conflict material from being sent, and sends the rest", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "M", "other.tex": "O" },
          remote: { "main.tex": "M", "other.tex": "O" },
          markerPaths: ["main.tex"],
        });
        yield* write(w.folder, { "main.tex": marked, "other.tex": "O, edited here" });
        expect(yield* w.sync()).toMatchObject({ publication: { _tag: "accepted" } });
        expect(w.pushes).toHaveLength(1);
        // Only the file with conflict material waits; Overleaf keeps its version of it.
        expect((yield* w.overleafNow).contents).toEqual({
          "main.tex": "M",
          "other.tex": "O, edited here",
        });
        expect((yield* w.connection).markers).toEqual([
          { path: "main.tex", folderPaths: [], overleafPaths: ["main.tex"] },
        ]);
      }),
    ),
  );

  it.live("settles a push whose record was lost by Overleaf's head, without sending again", () => {
    let crash = true;
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A" },
          remote: { "main.tex": "A" },
          // The push went through; the process dies before recording it.
          at: (point) =>
            crash && point === "sent" ? Effect.die(new Error("process died")) : Effect.void,
        });
        yield* write(w.folder, { "main.tex": "A, edited here" });
        const prepared = yield* w.coordinator.prepare({ connectionId: CONNECTION });
        if (prepared._tag !== "review") return yield* Effect.die(prepared);
        const request = {
          connectionId: CONNECTION,
          requestId: "request-1",
          reviewId: prepared.review.id,
          digest: prepared.review.digest,
          acknowledgements: prepared.review.binding.acknowledgements,
        };
        expect(Exit.isFailure(yield* Effect.exit(w.coordinator.confirm(request)))).toBe(true);
        crash = false;
        expect((yield* w.connection).attempts).toMatchObject([{ outcome: "unknown" }]);
        expect(yield* w.coordinator.recover({ connectionId: CONNECTION })).toMatchObject({
          attempts: { accepted: [1], unresolved: [] },
        });
        const overleaf = yield* w.overleafNow;
        const after = yield* w.connection;
        expect(after.attempts).toMatchObject([
          { outcome: "accepted", evidence: "remote-head-tree" },
        ]);
        expect(after.base).toMatchObject({
          commit: after.attempts[0]!.candidateCommit,
          tree: overleaf.tree,
        });
        // Repeating the confirmation returns its receipt, left running by the crash;
        // it never sends again.
        expect(yield* w.coordinator.confirm(request)).toMatchObject({
          _tag: "duplicate",
          receipt: { status: "running" },
        });
        expect(w.pushes).toHaveLength(1);
      }),
    );
  });

  it.live("leaves a send unknown without positive evidence, and the review says so", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A" },
          remote: { "main.tex": "A" },
          // Nothing reached Overleaf, and nothing says so.
          push: () => Effect.succeed({ _tag: "unknown" as const, detail: "timed out" }),
        });
        yield* write(w.folder, { "main.tex": "A, edited here" });
        expect(yield* w.sync()).toMatchObject({
          publication: { _tag: "unknown", attemptNumber: 1 },
        });
        // Overleaf still holds the parent: that proves nothing either way.
        expect(yield* w.coordinator.recover({ connectionId: CONNECTION })).toMatchObject({
          attempts: { accepted: [], unresolved: [1] },
        });
        const next = yield* w.coordinator.prepare({ connectionId: CONNECTION });
        if (next._tag !== "review") return yield* Effect.die(next);
        const [attempt] = (yield* w.connection).attempts;
        expect(attempt).toMatchObject({ outcome: "unknown", evidence: null });
        expect(next.review.binding.warnings).toContainEqual({
          kind: "unresolved-publication",
          attemptNumber: 1,
          candidateCommit: attempt!.candidateCommit,
        });
        expect(next.review.binding.acknowledgements).toContain("unresolved-publication");
      }),
    ),
  );

  it.live("records an explicit out-of-date answer and keeps the base", () => {
    let collaborate: (() => Effect.Effect<void>) | undefined;
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A", "other.tex": "O" },
          remote: { "main.tex": "A", "other.tex": "O" },
          // A collaborator pushes between the review's fetch and this send.
          at: (point) => (point === "recorded" && collaborate ? collaborate() : Effect.void),
        });
        collaborate = () =>
          Effect.orDie(Effect.asVoid(w.collaborate({ "main.tex": "A", "other.tex": "O2" })));
        yield* write(w.folder, { "main.tex": "A, edited here" });
        const before = yield* w.connection;
        expect(yield* w.sync()).toMatchObject({ publication: { _tag: "out-of-date" } });
        collaborate = undefined;
        const after = yield* w.connection;
        expect(after.attempts).toMatchObject([
          { outcome: "out-of-date", evidence: "push-out-of-date" },
        ]);
        // The base is the apply's, not the candidate.
        expect(after.base.generation).toBe(before.base.generation + 1);
        expect(after.base.commit).not.toBe(after.attempts[0]!.candidateCommit);
        expect(w.pushes).toHaveLength(1);
        // A new review brings the collaborator's change and sends the edit again only on confirmation.
        const next = yield* w.coordinator.prepare({ connectionId: CONNECTION });
        if (next._tag !== "review") return yield* Effect.die(next);
        expect(next.review.incoming.length).toBe(1);
        expect(next.review.outgoing.length).toBe(1);
        expect(w.pushes).toHaveLength(1);
      }),
    );
  });

  it.live("never applies into a retention folder replaced after the sync found it", () => {
    let vault = "";
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          synced: { "main.tex": "A" },
          remote: { "main.tex": "B" },
          at: (point) =>
            point === "linked"
              ? Effect.promise(async () => {
                  await NodeFSP.rename(vault, `${vault}-replaced`);
                  await NodeFSP.mkdir(vault, { mode: 0o700 });
                })
              : Effect.void,
        });
        vault = w.vault;
        expect(yield* Effect.flip(w.sync())).toMatchObject({
          _tag: "OverleafRetentionUnavailableError",
          reason: "vault-replaced",
        });
        expect(yield* read(w.folder, "main.tex")).toBe("A");
      }),
    );
  });
});
