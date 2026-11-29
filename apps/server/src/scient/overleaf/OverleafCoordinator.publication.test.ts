// @effect-diagnostics nodeBuiltinImport:off -- Real folders, Git and native publication.
/**
 * Publication (contract sections 5 and 6, acceptance A03, A07–A09, A12–A15, A31)
 * against a real local bare repository standing in for Overleaf, with real fetch
 * and push, real folders and the real applier. Every test counts pushes.
 */
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { OverleafGitError } from "./OverleafGitExecutor.ts";
import type { OverleafRepositoryError, PushOutcome } from "./OverleafRepository.ts";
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
  it.live("isolates refs, objects and remotes across copies of a starting repository", () =>
    run(
      Effect.gen(function* () {
        const initial = { "main.tex": "A" };
        const input = { overleaf: "git" as const, synced: initial, remote: initial };
        const first = yield* world(input);
        const base = yield* first.overleafNow;
        const [entry] = yield* first.repos.readTree({ repo: first.repo, tree: base.tree });
        const object = NodePath.join(
          first.repo,
          "objects",
          entry!.oid.slice(0, 2),
          entry!.oid.slice(2),
        );
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(
            NodePath.join(first.repo, "refs", "heads", "private"),
            base.commit + "\n",
          );
          await NodeFSP.chmod(object, 0o600);
          await NodeFSP.writeFile(object, "damaged private blob");
          await NodeFSP.writeFile(
            NodePath.join(first.repo, "config"),
            '[remote "origin"]\nurl = invalid\n',
          );
        });
        yield* first.collaborate({ "main.tex": "first only" });
        const second = yield* world(input);
        expect(
          yield* Effect.promise(() => NodeFSP.readdir(NodePath.join(second.repo, "refs", "heads"))),
        ).not.toContain("private");
        expect(
          new TextDecoder().decode(
            yield* second.repos.readBlob({
              repo: second.repo,
              oid: entry!.oid,
              maxBytes: 1024,
            }),
          ),
        ).toBe("A");
        expect((yield* second.overleafNow).contents).toEqual(initial);
        yield* second.collaborate({ "main.tex": "second only" });
        const head = yield* second.repos.fetch({
          repo: second.repo,
          branch: "main",
          token: new TextEncoder().encode("test-token"),
        });
        expect(head.commit).toBe((yield* second.overleafNow).commit);
        expect((yield* first.overleafNow).contents).toEqual({ "main.tex": "first only" });
      }),
    ),
  );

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

  it.live("sends nothing for an incoming-only sync", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A" },
          remote: { "main.tex": "B" },
        });
        expect(yield* w.sync()).toMatchObject({ publication: { _tag: "none" } });
        expect(w.pushes).toHaveLength(0);
        expect((yield* w.connection).attempts).toEqual([]);
        expect(yield* read(w.folder, "main.tex")).toBe("B");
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

  it.live("sends nothing when a file Overleaf deleted is back before verification", () => {
    let folder = "";
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "a.tex": "A", "gone.tex": "old" },
          remote: { "a.tex": "A" },
          // The deletion is applied; then the file is written again before verification.
          at: (point) =>
            point === "adopted" ? write(folder, { "gone.tex": "new work" }) : Effect.void,
        });
        folder = w.folder;
        yield* write(w.folder, { "a.tex": "B" });
        expect(yield* w.sync()).toMatchObject({ publication: { _tag: "not-verified" } });
        expect(w.pushes).toHaveLength(0);
        expect(yield* read(w.folder, "gone.tex")).toBe("new work");
      }),
    );
  });

  it.live("sends the verified candidate, not an edit made after verification", () => {
    let folder = "";
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A" },
          remote: { "main.tex": "A" },
          at: (point) =>
            point === "recorded"
              ? write(folder, { "main.tex": "edited after verifying" })
              : Effect.void,
        });
        folder = w.folder;
        yield* write(w.folder, { "main.tex": "A, edited here" });
        expect(yield* w.sync()).toMatchObject({ publication: { _tag: "accepted" } });
        expect((yield* w.overleafNow).contents).toEqual({ "main.tex": "A, edited here" });
        expect(yield* read(w.folder, "main.tex")).toBe("edited after verifying");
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

  it.live("blocks the send when conflict material sits where nothing is held", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "M", "other.tex": "O" },
          remote: { "main.tex": "M", "other.tex": "O" },
          // The applier reports marks at a path the review does not hold.
          applier: (real) => ({
            ...real,
            apply: (input) =>
              Effect.map(real.apply(input), (result) => ({
                ...result,
                outcome: "attention" as const,
                markerPaths: ["other.tex"],
              })),
          }),
        });
        yield* write(w.folder, { "other.tex": "O, edited here" });
        expect(yield* w.sync()).toMatchObject({
          publication: { _tag: "blocked", reason: "attention" },
        });
        expect(w.pushes).toHaveLength(0);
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

  it.live("finds an accepted push in history after a collaborator reverted it", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A" },
          remote: { "main.tex": "A" },
          // Sent, but the answer never arrived.
          push: (send) => Effect.as(send, { _tag: "unknown" as const, detail: "connection reset" }),
        });
        yield* write(w.folder, { "main.tex": "A, edited here" });
        expect(yield* w.sync()).toMatchObject({ publication: { _tag: "unknown" } });
        yield* w.collaborate({ "main.tex": "A" });
        const next = yield* w.coordinator.prepare({ connectionId: CONNECTION });
        if (next._tag !== "review") return yield* Effect.die(next);
        const after = yield* w.connection;
        expect(after.attempts).toMatchObject([{ outcome: "accepted", evidence: "remote-history" }]);
        expect(after.base.commit).toBe(after.attempts[0]!.candidateCommit);
        // The revert comes back as Overleaf's change, never sent again.
        expect(next.review.incoming.map((change) => change.kind)).toEqual(["modified"]);
        expect(next.review.binding.warnings).toEqual([]);
        expect(w.pushes).toHaveLength(1);
      }),
    ),
  );

  it.live("takes nothing from a rewritten history that only happens to hold the same tree", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "a.tex": "A" },
          remote: { "a.tex": "A" },
          push: () => Effect.succeed({ _tag: "unknown" as const, detail: "never sent" }),
        });
        yield* write(w.folder, { "a.tex": "B" });
        expect(yield* w.sync()).toMatchObject({ publication: { _tag: "unknown" } });
        const before = yield* w.connection;
        // Overleaf's history is replaced: one unrelated commit holds the candidate's tree,
        // but neither the recorded parent nor the candidate commit is in it.
        yield* w.rewriteHistory([{ "a.tex": "B" }, { "a.tex": "C" }]);
        expect(yield* w.coordinator.recover({ connectionId: CONNECTION })).toMatchObject({
          attempts: { accepted: [], unresolved: [1] },
        });
        const after = yield* w.connection;
        expect(after.attempts).toMatchObject([{ outcome: "unknown" }]);
        expect(after.base).toEqual(before.base);
      }),
    ),
  );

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

  it.live("records a send refused by Overleaf's rate limit as never sent", () => {
    let limited = true;
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A" },
          remote: { "main.tex": "A" },
          push: (send) =>
            limited
              ? Effect.fail(
                  new OverleafGitError({
                    reason: "non-zero-exit",
                    exitCode: 128,
                    detail: "fatal: remote error: no git access\nRate-limit exceeded.",
                  }),
                )
              : send,
        });
        yield* write(w.folder, { "main.tex": "A, edited here" });
        expect(yield* w.sync()).toMatchObject({
          publication: { _tag: "not-sent", attemptNumber: 1, reason: "rate-limited" },
        });
        expect((yield* w.connection).attempts).toMatchObject([
          { outcome: "not-sent", evidence: "send-refused" },
        ]);
        expect((yield* w.overleafNow).contents).toEqual({ "main.tex": "A" });
        limited = false;
        expect(yield* w.sync("request-2")).toMatchObject({
          publication: { _tag: "accepted", attemptNumber: 2 },
        });
        expect((yield* w.overleafNow).contents).toEqual({ "main.tex": "A, edited here" });
      }),
    );
  });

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

  it.live("supersedes an unknown send; its late acceptance never moves the newer base", () => {
    let delayed: Effect.Effect<PushOutcome, OverleafGitError | OverleafRepositoryError> | undefined;
    let pushes = 0;
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A" },
          remote: { "main.tex": "A" },
          // The first send is held back with no answer; the second meets the rate limit.
          push: (send) => {
            pushes += 1;
            if (pushes === 1) {
              delayed = send;
              return Effect.succeed({ _tag: "unknown" as const, detail: "timed out" });
            }
            return Effect.fail(
              new OverleafGitError({
                reason: "non-zero-exit",
                exitCode: 128,
                detail: "fatal: remote error: no git access\nRate-limit exceeded.",
              }),
            );
          },
        });
        yield* write(w.folder, { "main.tex": "A, edited here" });
        expect(yield* w.sync()).toMatchObject({ publication: { _tag: "unknown" } });
        const [first] = (yield* w.connection).attempts;
        // A later sync moves the base while Overleaf still holds the first send's parent.
        yield* write(w.folder, { "main.tex": "A, edited again" });
        expect(yield* w.sync("request-2")).toMatchObject({
          publication: { _tag: "not-sent", attemptNumber: 2, reason: "rate-limited" },
        });
        const later = yield* w.connection;
        expect(later.attempts).toMatchObject([
          { attemptNumber: 1, outcome: "superseded-unresolved" },
          { attemptNumber: 2, outcome: "not-sent" },
        ]);
        // The first send arrives late.
        expect(yield* delayed!).toEqual({ _tag: "accepted" });
        const next = yield* w.coordinator.prepare({ connectionId: CONNECTION });
        if (next._tag !== "review") return yield* Effect.die(next);
        const after = yield* w.connection;
        expect(after.attempts[0]).toMatchObject({
          outcome: "accepted",
          evidence: "remote-head-tree",
        });
        expect(after.base).toEqual(later.base);
        expect(first!.candidateCommit).not.toBe(after.base.commit);
      }),
    );
  });

  it.live("settles sends Overleaf moved on from without them as never sent", () => {
    let pushes = 0;
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A", "other.tex": "O" },
          remote: { "main.tex": "A", "other.tex": "O" },
          // Never sent, never answered; the second send meets the rate limit.
          push: () => {
            pushes += 1;
            return pushes === 2
              ? Effect.fail(
                  new OverleafGitError({
                    reason: "non-zero-exit",
                    exitCode: 128,
                    detail: "fatal: remote error: no git access\nRate-limit exceeded.",
                  }),
                )
              : Effect.succeed({ _tag: "unknown" as const, detail: "timed out" });
          },
        });
        for (const [request, edit] of [
          ["request-1", "A, first"],
          ["request-2", "A, second"],
          ["request-3", "A, third"],
        ] as const) {
          yield* write(w.folder, { "main.tex": edit });
          yield* w.sync(request);
        }
        expect((yield* w.connection).attempts).toMatchObject([
          { attemptNumber: 1, outcome: "superseded-unresolved" },
          { attemptNumber: 2, outcome: "not-sent" },
          { attemptNumber: 3, outcome: "unknown" },
        ]);
        // Overleaf still holds their parent: they could still arrive.
        expect(yield* w.coordinator.recover({ connectionId: CONNECTION })).toMatchObject({
          attempts: { unresolved: [1, 3] },
        });
        // Overleaf moves on without them: neither can ever be applied there.
        yield* w.collaborate({ "main.tex": "A", "other.tex": "O2" });
        const next = yield* w.coordinator.prepare({ connectionId: CONNECTION });
        if (next._tag !== "review") return yield* Effect.die(next);
        expect((yield* w.connection).attempts).toMatchObject([
          { attemptNumber: 1, outcome: "not-sent", evidence: "send-refused" },
          { attemptNumber: 2, outcome: "not-sent" },
          { attemptNumber: 3, outcome: "not-sent", evidence: "send-refused" },
        ]);
        expect(next.review.binding.acknowledgements).not.toContain("unresolved-publication");
      }),
    );
  });

  it.live("never takes a send Overleaf rewrote, then buried, for one never sent", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A", "other.tex": "O" },
          remote: { "main.tex": "A", "other.tex": "O" },
          // The push lands; its answer is lost.
          push: (send) => send.pipe(Effect.as({ _tag: "unknown" as const, detail: "timed out" })),
        });
        yield* write(w.folder, { "main.tex": "A, sent" });
        yield* w.sync("request-1");
        const [attempt] = (yield* w.connection).attempts;
        expect(attempt).toMatchObject({ outcome: "unknown" });
        // Overleaf replaces the landed commit with its own of the same files on the same
        // parent, then far more edits than the bounded history looks at.
        yield* w.replaceHead(attempt!.parentCommit, { "main.tex": "A, sent", "other.tex": "O" });
        yield* w.collaborateHistory(
          Array.from({ length: 70 }, (_, edit) => ({
            "main.tex": "A, sent",
            "other.tex": `O${edit}`,
          })),
        );
        const next = yield* w.coordinator.prepare({ connectionId: CONNECTION });
        if (next._tag !== "review") return yield* Effect.die(next);
        expect((yield* w.connection).attempts[0]).toMatchObject({
          attemptNumber: 1,
          outcome: "accepted",
          evidence: "remote-history",
        });
      }),
    ),
  );

  it.live("finds the retention folder once for a sync that applies and sends", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A", "other.tex": "O" },
          remote: { "main.tex": "A", "other.tex": "O2" },
        });
        let located = 0;
        const coordinator = yield* w.coordinatorWith({
          ...w.store,
          prepareRetention: (input) => {
            located += 1;
            return w.store.prepareRetention(input);
          },
        });
        yield* write(w.folder, { "main.tex": "A, edited here" });
        const prepared = yield* coordinator.prepare({ connectionId: CONNECTION });
        if (prepared._tag !== "review") return yield* Effect.die(prepared);
        located = 0;
        expect(
          yield* coordinator.confirm({
            connectionId: CONNECTION,
            requestId: "request-1",
            reviewId: prepared.review.id,
            digest: prepared.review.digest,
            acknowledgements: prepared.review.binding.acknowledgements,
          }),
        ).toMatchObject({
          adopted: { outcome: "complete" },
          publication: { _tag: "accepted", attemptNumber: 1 },
        });
        expect(located).toBe(1);
      }),
    ),
  );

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

  it.live("records a send Git gave up on at Overleaf's ref advertisement as never sent", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A" },
          remote: { "main.tex": "A" },
          push: () =>
            Effect.fail(
              new OverleafGitError({
                reason: "non-zero-exit",
                exitCode: 128,
                detail: "fatal: Authentication failed for 'https://git.overleaf.com/x/'",
              }),
            ),
        });
        yield* write(w.folder, { "main.tex": "A, edited here" });
        expect(yield* w.sync()).toMatchObject({
          publication: { _tag: "not-sent", attemptNumber: 1, reason: "access-denied" },
        });
        expect((yield* w.connection).attempts).toMatchObject([
          { outcome: "not-sent", evidence: "send-refused" },
        ]);
      }),
    ),
  );

  it.live("records a send refused when the credential changed since the review", () => {
    let epoch = 0;
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A" },
          remote: { "main.tex": "A" },
          credentialEpoch: () => epoch,
          at: (point) =>
            point === "adopted"
              ? Effect.sync(() => {
                  epoch = 1;
                })
              : Effect.void,
        });
        yield* write(w.folder, { "main.tex": "A, edited here" });
        expect(yield* w.sync()).toMatchObject({
          publication: { _tag: "not-sent", attemptNumber: 1 },
        });
        expect((yield* w.connection).attempts).toMatchObject([
          { outcome: "not-sent", evidence: "send-refused" },
        ]);
        expect(w.pushes).toHaveLength(0);
        expect((yield* w.overleafNow).contents).toEqual({ "main.tex": "A" });
      }),
    );
  });

  it.live("records a send refused when the checkout changed before admission", () => {
    let bulk: Effect.Effect<void> = Effect.void;
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A" },
          remote: { "main.tex": "A" },
          // After the section is released and before admission, a pull changes the checkout.
          at: (point) => (point === "admitting" ? bulk : Effect.void),
        });
        bulk = Effect.orDie(w.barrier.bulk(w.checkout, Effect.void));
        yield* write(w.folder, { "main.tex": "A, edited here" });
        expect(yield* w.sync()).toMatchObject({
          publication: { _tag: "not-sent", attemptNumber: 1 },
        });
        expect((yield* w.connection).attempts).toMatchObject([
          { outcome: "not-sent", evidence: "send-refused" },
        ]);
        expect(w.pushes).toHaveLength(0);
      }),
    );
  });

  it.live("records a send refused when the checkout was replaced before admission", () => {
    let replace: Effect.Effect<void> = Effect.void;
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A" },
          remote: { "main.tex": "A" },
          at: (point) => (point === "admitting" ? replace : Effect.void),
        });
        // Another checkout now stands at the same path, at the same (first) epoch.
        replace = Effect.promise(async () => {
          await NodeFSP.rename(w.checkout, `${w.checkout}-old`);
          await NodeFSP.mkdir(NodePath.join(w.checkout, ".git"), { recursive: true });
          await NodeFSP.mkdir(w.folder);
          await NodeFSP.writeFile(NodePath.join(w.folder, "main.tex"), "A, edited here");
        });
        yield* write(w.folder, { "main.tex": "A, edited here" });
        expect(yield* w.sync()).toMatchObject({ publication: { _tag: "not-sent" } });
        expect(w.pushes).toHaveLength(0);
      }),
    );
  });

  it.live("records a send refused when the folder was replaced before admission", () => {
    let replace: Effect.Effect<void> = Effect.void;
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A" },
          remote: { "main.tex": "A" },
          at: (point) => (point === "admitting" ? replace : Effect.void),
        });
        // The same checkout at the same epoch, but another folder at the connection's path.
        replace = Effect.promise(async () => {
          await NodeFSP.rename(w.folder, `${w.folder}-old`);
          await NodeFSP.mkdir(w.folder);
          await NodeFSP.writeFile(NodePath.join(w.folder, "main.tex"), "A, edited here");
        });
        yield* write(w.folder, { "main.tex": "A, edited here" });
        expect(yield* w.sync()).toMatchObject({ publication: { _tag: "not-sent" } });
        expect(w.pushes).toHaveLength(0);
      }),
    );
  });

  it.live("records a send refused when a nested checkout around the folder went away", () => {
    let unnest: Effect.Effect<void> = Effect.void;
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A" },
          remote: { "main.tex": "A" },
          at: (point) => (point === "admitting" ? unnest : Effect.void),
        });
        // The folder is a checkout of its own inside the connected one. A bulk change
        // removes its marker: the remaining chain's epochs add up as before.
        yield* Effect.promise(() => NodeFSP.mkdir(NodePath.join(w.folder, ".git")));
        unnest = Effect.orDie(
          w.barrier.bulk(
            w.folder,
            Effect.promise(() =>
              NodeFSP.rm(NodePath.join(w.folder, ".git"), { recursive: true, force: true }),
            ),
          ),
        );
        yield* write(w.folder, { "main.tex": "A, edited here" });
        expect(yield* w.sync()).toMatchObject({ publication: { _tag: "not-sent" } });
        expect(w.pushes).toHaveLength(0);
      }),
    );
  });

  it.live("records a send refused when the credential is renewed while admission waits", () => {
    let epoch = 0;
    let armed = false;
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A" },
          remote: { "main.tex": "A" },
          credentialEpoch: () => epoch,
          at: (point) =>
            point === "admitting"
              ? Effect.sync(() => {
                  armed = true;
                })
              : Effect.void,
          // The renewal lands as admission enters its section, before it decides.
          barrier: (real) => ({
            ...real,
            application: (path, body, options) =>
              Effect.suspend(() => {
                if (armed) {
                  armed = false;
                  epoch = 1;
                }
                return real.application(path, body, options);
              }),
          }),
        });
        yield* write(w.folder, { "main.tex": "A, edited here" });
        expect(yield* w.sync()).toMatchObject({ publication: { _tag: "not-sent" } });
        expect(w.pushes).toHaveLength(0);
      }),
    );
  });

  it.live("lets a pull of the checkout run while the result is being sent", () => {
    let bulk: Effect.Effect<void> = Effect.void;
    let pulled = false;
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "A" },
          remote: { "main.tex": "A" },
          // The network is never awaited while holding the checkout: a pull started during
          // the push runs to the end (holding the section would leave it waiting forever).
          push: (send) => Effect.andThen(bulk, send),
        });
        bulk = Effect.orDie(
          w.barrier.bulk(
            w.checkout,
            Effect.sync(() => {
              pulled = true;
            }),
          ),
        );
        yield* write(w.folder, { "main.tex": "A, edited here" });
        expect(yield* w.sync()).toMatchObject({ publication: { _tag: "accepted" } });
        expect(pulled).toBe(true);
        expect(w.pushes).toHaveLength(1);
      }),
    );
  });

  it.live("refuses a sync with changes to send once sixteen sends are unresolved", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({ synced: { "main.tex": "A" }, remote: { "main.tex": "A" } });
        const current = yield* w.connection;
        yield* w.store.replaceConnection({
          expectedRevision: current.revision,
          next: {
            ...current,
            revision: current.revision + 1,
            lastAttemptNumber: 16,
            attempts: Array.from({ length: 16 }, (_, n) => ({
              attemptNumber: n + 1,
              operationId: `operation-${n}`,
              requestId: `request-${n}`,
              planDigest: "0".repeat(64),
              authority: current.binding,
              branch: "main" as const,
              parentCommit: current.base.commit!,
              // Sends no evidence will settle: candidates Overleaf never had.
              candidateCommit: (n + 1).toString(16).padStart(40, "a"),
              candidateTree: (n + 1).toString(16).padStart(40, "b"),
              baseGeneration: current.base.generation,
              outcome: "unknown" as const,
              evidence: null,
              recordedAt: "2026-10-23T12:00:00.000Z",
            })),
            updatedAt: "2026-10-23T12:00:00.000Z",
          },
        });
        yield* write(w.folder, { "main.tex": "A, edited here" });
        const prepared = yield* w.coordinator.prepare({ connectionId: CONNECTION });
        if (prepared._tag !== "review") return yield* Effect.die(prepared);
        const refused = yield* Effect.flip(
          w.coordinator.confirm({
            connectionId: CONNECTION,
            requestId: "request-1",
            reviewId: prepared.review.id,
            digest: prepared.review.digest,
            acknowledgements: prepared.review.binding.acknowledgements,
          }),
        );
        expect(refused).toMatchObject({
          _tag: "OverleafRetainedLimitError",
          limit: "attempts",
        });
        expect((yield* w.connection).activeApply).toBeNull();
        expect(w.pushes).toHaveLength(0);
      }),
    ),
  );
});
