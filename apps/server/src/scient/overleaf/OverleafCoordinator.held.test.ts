// oxlint-disable effecttsgo/node-builtin-import -- Real folders, Git and native publication.
/**
 * Holding back only a file with conflict marks (design section 4.2, engine
 * addition 1), against a real local bare repository standing in for Overleaf:
 * the marked file keeps Overleaf's version, at Overleaf's paths, until its marks
 * are gone; everything else is sent.
 */
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import type { OverleafCoordinator } from "./OverleafCoordinator.ts";
import { overleafConflictKey } from "./OverleafReview.ts";
import {
  CONNECTION,
  hasPrivateFoldersAndIdentity,
  read,
  run,
  world,
  write,
} from "./OverleafCoordinator.testkit.ts";
import { type ConflictChoice, hasConflictMarkers } from "./syncRules.ts";

/** A long file with one line that differs, so renames are recognized by content. */
const doc = (line: string) =>
  `${[
    "\\section{Introduction}",
    ...Array.from({ length: 30 }, (_, n) => `Shared opening sentence ${n} of the paper.`),
    line,
    ...Array.from({ length: 30 }, (_, n) => `Shared closing sentence ${n} of the paper.`),
    "\\end{document}",
  ].join("\n")}\n`;

type World = Effect.Success<ReturnType<typeof world>>;

/**
 * Prepares, chooses `choice` for every conflict, and confirms the review as offered.
 * Conflicts `known` in advance are chosen by key in the first review.
 */
const syncChoosing = (
  coordinator: OverleafCoordinator["Service"],
  choice: ConflictChoice,
  options: {
    readonly requestId?: string;
    readonly select?: ReadonlyArray<string>;
    readonly known?: ReadonlyArray<ReadonlyArray<string>>;
    readonly release?: ReadonlyArray<string>;
  } = {},
) =>
  Effect.gen(function* () {
    const selections = (choices: ReadonlyMap<string, ConflictChoice>) => ({
      selectedAdditions: options.select ?? [],
      collisionPaths: [],
      choices,
      releaseMarked: options.release ?? [],
    });
    const open = yield* coordinator.prepare({
      connectionId: CONNECTION,
      selections: selections(
        new Map((options.known ?? []).map((paths) => [overleafConflictKey(paths), choice])),
      ),
    });
    if (open._tag !== "review") return yield* Effect.die(open);
    const prepared = open.review.conflicts.every((conflict) => conflict.chosen !== null)
      ? open
      : yield* coordinator.prepare({
          connectionId: CONNECTION,
          selections: selections(
            new Map(open.review.conflicts.map((conflict) => [conflict.key, choice])),
          ),
        });
    if (prepared._tag !== "review") return yield* Effect.die(prepared);
    const result = yield* coordinator.confirm({
      connectionId: CONNECTION,
      requestId: options.requestId ?? "request-1",
      reviewId: prepared.review.id,
      digest: prepared.review.digest,
      acknowledgements: prepared.review.binding.acknowledgements,
    });
    return { conflicts: open.review.conflicts, review: prepared.review, result };
  });

const marked = (w: World, path: string) =>
  Effect.map(read(w.folder, path), (text) => text !== null && hasConflictMarkers(text));

/** With the scripted Overleaf: the files of the last commit sent. */
const lastSent = (w: World) =>
  Effect.gen(function* () {
    const tree = yield* w.repos.treeOf({ repo: w.repo, commit: w.pushes.at(-1)! });
    const contents: Record<string, string> = {};
    for (const entry of yield* w.repos.readTree({ repo: w.repo, tree }))
      contents[entry.path] = new TextDecoder().decode(
        yield* w.repos.readBlob({ repo: w.repo, oid: entry.oid, maxBytes: 1024 * 1024 }),
      );
    return contents;
  });

/** Scient's marks alone: too unlike any file's other text for Git to see a rename. */
const SHORT_MARKS = "<<<<<<< Scient\nmine\n=======\ntheirs\n>>>>>>> Overleaf\n";

/** Moves a file in the folder, over any file already at `to`. */
const move = (w: World, from: string, to: string) =>
  Effect.promise(() => NodeFSP.rename(NodePath.join(w.folder, from), NodePath.join(w.folder, to)));

/**
 * Rewrites the stored connection document as version 1 recorded it; `settled`
 * paths no longer have marks recorded.
 */
const toVersion1 = (w: World, settled: ReadonlyArray<string> = []) =>
  Effect.promise(async () => {
    const file = NodePath.join(
      w.stateRoot,
      (await NodeFSP.readdir(w.stateRoot, { recursive: true })).find((path) =>
        path.endsWith("connections/connection-1.json"),
      )!,
    );
    const document = JSON.parse(await NodeFSP.readFile(file, "utf8"));
    document.schemaVersion = 1;
    document.markerPaths = document.markers
      .map((record: { path: string }) => record.path)
      .filter((path: string) => !settled.includes(path));
    delete document.markers;
    if (document.activeApply !== null) {
      document.activeApply.priorMarkers = document.activeApply.priorMarkers.map(
        (held: { path: string }) => held.path,
      );
      delete document.activeApply.markers;
    }
    for (const copy of document.retention.copies) delete copy.markerLinks;
    await NodeFSP.writeFile(file, JSON.stringify(document));
  });

/** The first sync's conflict, on main.tex, chosen up front. */
const MAIN = { known: [["main.tex"]] };

/** Conflict marks as Scient's merge writes them, inside a long file. */
const scientMarks = doc("<<<<<<< Scient\nmine\n=======\ntheirs\n>>>>>>> Overleaf");

/**
 * The first sync of each case: main.tex conflicts and is merged in the editor
 * (conflict marks written), while other.tex has an edit to send.
 */
const heldWorld = (at?: Parameters<typeof world>[0]["at"], overleaf: "git" | "scripted" = "git") =>
  Effect.gen(function* () {
    const w = yield* world({
      overleaf,
      synced: { "main.tex": doc("one"), "other.tex": "O" },
      remote: { "main.tex": doc("theirs"), "other.tex": "O" },
      ...(at ? { at } : {}),
    });
    yield* write(w.folder, { "main.tex": doc("mine"), "other.tex": "O, edited here" });
    return w;
  });

const helperDescribe = describe.skipIf(!hasPrivateFoldersAndIdentity);
helperDescribe("OverleafCoordinator, holding back a file with conflict marks", () => {
  it.live(
    "sends a resolved held conflict after an atomic save and server restart without an explicit release",
    () =>
      run(
        Effect.gen(function* () {
          const ask = (value: string) => `% STRESS-R2-ASK\n${value}\n`;
          const resolution = "value LOCAL-ASK\nvalue REMOTE-ASK";
          const w = yield* world({
            overleaf: "git",
            synced: {
              "ask.tex": ask("value BASE"),
              "notes.md": "Notes\n=======\n",
              "merge.tex": "value BASE-MERGE\n",
            },
            remote: {
              "ask.tex": ask("value REMOTE-ASK"),
              "notes.md": "Notes\n=======\n",
              "merge.tex": "value REMOTE-MERGE\n",
            },
          });
          yield* write(w.folder, {
            "ask.tex": ask("value LOCAL-ASK"),
            "merge.tex": "value LOCAL-MERGE\n",
          });
          const first = yield* syncChoosing(w.coordinator, "markers");
          expect(first.result).toMatchObject({ publication: { _tag: "none" } });
          expect(yield* marked(w, "ask.tex")).toBe(true);
          expect(yield* marked(w, "merge.tex")).toBe(true);
          const remote = yield* w.overleafNow;
          expect((yield* w.connection).base.tree).toBe(remote.tree);

          yield* write(w.folder, { "resolved.tmp": ask(resolution) });
          yield* move(w, "resolved.tmp", "ask.tex");
          const coordinator = (yield* w.restart()).coordinator;
          const next = yield* coordinator.prepare({ connectionId: CONNECTION });
          if (next._tag !== "review") return yield* Effect.die(next);
          expect(next.review.conflicts).toEqual([]);
          expect(next.review.unresolvedMarkers).toEqual(["merge.tex"]);
          expect(next.review.binding.heldPaths).toEqual(["merge.tex"]);
          expect(next.review.outgoing).toEqual([{ kind: "modified", path: "ask.tex" }]);
          expect(next.review.upToDate).toBe(false);
          expect(
            yield* coordinator.confirm({
              connectionId: CONNECTION,
              requestId: "request-2",
              reviewId: next.review.id,
              digest: next.review.digest,
              acknowledgements: next.review.binding.acknowledgements,
            }),
          ).toMatchObject({ publication: { _tag: "accepted" } });
          expect((yield* w.overleafNow).contents).toEqual({
            ...remote.contents,
            "ask.tex": ask(resolution),
          });
          expect(yield* marked(w, "merge.tex")).toBe(true);
          expect((yield* w.connection).markers.map((record) => record.path)).toEqual(["merge.tex"]);
        }),
      ),
  );

  it.live("sends everything but the marked file, across syncs, until its marks are gone", () =>
    run(
      Effect.gen(function* () {
        const heading = "Results\n=======\n\nAll good.\n";
        const updatedHeading = "Results\n=======\n\nUpdated.\n";
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": doc("one"), "notes.md": "Notes\n" },
          remote: { "main.tex": doc("theirs"), "notes.md": "Notes\n" },
        });
        yield* write(w.folder, { "main.tex": doc("mine"), "notes.md": heading });
        const first = yield* syncChoosing(w.coordinator, "markers", MAIN);
        expect(first.review.binding.markerPaths).toEqual(["main.tex"]);
        expect(first.review.binding.heldPaths).toEqual(["main.tex"]);
        expect(first.review.outgoing).toEqual([{ kind: "modified", path: "notes.md" }]);
        expect(first.result).toMatchObject({
          _tag: "applied",
          adopted: { outcome: "attention", markerPaths: ["main.tex"] },
          publication: { _tag: "accepted", attemptNumber: 1 },
        });
        expect(yield* marked(w, "main.tex")).toBe(true);
        let overleaf = yield* w.overleafNow;
        expect(overleaf.contents).toEqual({
          "main.tex": doc("theirs"),
          "notes.md": heading,
        });
        let connection = yield* w.connection;
        expect(connection.markers).toEqual([
          { path: "main.tex", folderPaths: [], overleafPaths: ["main.tex"] },
        ]);
        // The base is what was sent: Overleaf's version of the held file.
        expect(connection.base.tree).toBe(overleaf.tree);
        expect(connection.attempts[0]).toMatchObject({
          outcome: "accepted",
          candidateTree: overleaf.tree,
        });

        // Carried over: the file stays held while it has marks; Overleaf's change to
        // another file comes in, and an edit goes out.
        yield* w.collaborate({
          "main.tex": doc("theirs"),
          "notes.md": heading,
          "new.tex": "N",
        });
        yield* write(w.folder, { "notes.md": updatedHeading });
        const carried = yield* syncChoosing(w.coordinator, "mine", { requestId: "request-2" });
        expect(carried.review.unresolvedMarkers).toEqual(["main.tex"]);
        expect(carried.review.outgoing).toEqual([{ kind: "modified", path: "notes.md" }]);
        expect(carried.result).toMatchObject({
          adopted: { outcome: "complete" },
          publication: { _tag: "accepted", attemptNumber: 2 },
        });
        expect((yield* w.overleafNow).contents).toEqual({
          "main.tex": doc("theirs"),
          "notes.md": updatedHeading,
          "new.tex": "N",
        });
        expect(yield* read(w.folder, "new.tex")).toBe("N");
        expect((yield* w.connection).markers).toEqual([
          { path: "main.tex", folderPaths: [], overleafPaths: ["main.tex"] },
        ]);

        // Settled: the user's merge goes out, and nothing is held any more.
        yield* write(w.folder, { "main.tex": doc("merged") });
        expect(yield* w.sync("request-3")).toMatchObject({
          publication: { _tag: "accepted", attemptNumber: 3 },
        });
        overleaf = yield* w.overleafNow;
        expect(overleaf.contents["main.tex"]).toBe(doc("merged"));
        connection = yield* w.connection;
        expect(connection.markers).toEqual([]);
        expect(connection.base.tree).toBe(overleaf.tree);
        expect(w.pushes).toHaveLength(3);
      }),
    ),
  );

  it.live("sends the rest after a restart between the apply and the send", () => {
    let crash = true;
    return run(
      Effect.gen(function* () {
        // The process dies once the apply is adopted, before anything is recorded to send.
        const w = yield* heldWorld(
          (point) =>
            crash && point === "adopted" ? Effect.die(new Error("process died")) : Effect.void,
          "scripted",
        );
        expect(
          Exit.isFailure(yield* Effect.exit(syncChoosing(w.coordinator, "markers", MAIN))),
        ).toBe(true);
        crash = false;
        const adopted = yield* w.connection;
        expect(adopted.activeApply).toBeNull();
        expect(adopted.attempts).toEqual([]);
        expect(adopted.markers).toEqual([
          { path: "main.tex", folderPaths: [], overleafPaths: ["main.tex"] },
        ]);
        expect(w.pushes).toHaveLength(0);
        // A new server process: nothing in memory survives, the record does.
        const restarted = yield* w.coordinatorWith(w.store);
        const next = yield* syncChoosing(restarted, "mine", { requestId: "request-2" });
        expect(next.review.unresolvedMarkers).toEqual(["main.tex"]);
        expect(next.review.outgoing).toEqual([{ kind: "modified", path: "other.tex" }]);
        expect(next.result).toMatchObject({ publication: { _tag: "accepted" } });
        expect(yield* lastSent(w)).toEqual({
          "main.tex": doc("theirs"),
          "other.tex": "O, edited here",
        });
        expect((yield* w.connection).markers).toEqual([
          { path: "main.tex", folderPaths: [], overleafPaths: ["main.tex"] },
        ]);
      }),
    );
  });

  it.live("places a version 1 pending apply's record where the apply put the file", () => {
    let crash = true;
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "old.tex": doc("theirs"), "other.tex": "O" },
          remote: { "new.tex": doc("theirs"), "other.tex": "O" },
          markerPaths: ["old.tex"],
          at: (point) =>
            crash && point === "applied" ? Effect.die(new Error("process died")) : Effect.void,
        });
        yield* write(w.folder, { "old.tex": scientMarks, "other.tex": "O2" });
        expect(Exit.isFailure(yield* Effect.exit(syncChoosing(w.coordinator, "mine")))).toBe(true);
        crash = false;
        // The pending apply as version 1 recorded it: folder paths from before the apply.
        yield* toVersion1(w);
        const restarted = yield* w.coordinatorWith(w.store);
        yield* restarted.recover({ connectionId: CONNECTION });
        expect(yield* marked(w, "new.tex")).toBe(true);
        expect((yield* w.connection).markers).toEqual([
          { path: "new.tex", folderPaths: [], overleafPaths: ["new.tex", "old.tex"] },
        ]);
        const next = yield* syncChoosing(restarted, "mine", { requestId: "request-2" });
        expect(next.review.binding.heldPaths).toContain("new.tex");
        expect(next.result).toMatchObject({ publication: { _tag: "accepted" } });
        expect((yield* w.overleafNow).contents).toEqual({
          "new.tex": doc("theirs"),
          "other.tex": "O2",
        });
      }),
    );
  });

  it.live("refuses to release a file whose path another held file keeps", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "a.tex": "A\n", "other.tex": "O" },
          remote: { "a.tex": "A\n", "other.tex": "O" },
          markerPaths: ["a.tex"],
        });
        yield* write(w.folder, { "a.tex": SHORT_MARKS });
        // The marked a.tex moves to b.tex unseen: b.tex keeps a.tex's Overleaf path.
        yield* move(w, "a.tex", "b.tex");
        yield* syncChoosing(w.coordinator, "mine", { select: ["b.tex"] });
        expect((yield* w.connection).markers).toEqual([
          { path: "b.tex", folderPaths: [], overleafPaths: ["a.tex"] },
        ]);
        // A guide quoting marks is written at a.tex, and asked to be sent as it is.
        const guide = "Guide\n<<<<<<< example\nmine\n=======\ntheirs\n>>>>>>> example\n";
        yield* write(w.folder, { "a.tex": guide, "other.tex": "O2" });
        const asked = yield* w.coordinator.prepare({
          connectionId: CONNECTION,
          selections: {
            selectedAdditions: [],
            collisionPaths: [],
            choices: new Map(),
            releaseMarked: ["a.tex"],
          },
        });
        expect(asked).toEqual({
          _tag: "refused",
          refusal: { reason: "release-held", path: "a.tex" },
        });
        // Without the request, the rest goes out and Overleaf keeps its a.tex.
        const next = yield* syncChoosing(w.coordinator, "mine", { requestId: "request-2" });
        expect(next.review.released).toEqual([]);
        expect(next.review.binding.heldPaths).toEqual(["a.tex", "b.tex"]);
        expect((yield* w.overleafNow).contents).toEqual({ "a.tex": "A\n", "other.tex": "O2" });
      }),
    ),
  );

  it.live("sends a file whose marks are its content once released, and only then", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": "same" },
          remote: { "main.tex": "same" },
        });
        const guide =
          "# How to resolve a conflict\n\n```text\n<<<<<<< Scient\nlocal text\n=======\nremote text\n>>>>>>> Overleaf\n```\n";
        yield* write(w.folder, { "guide.md": guide, "main.tex": "edited" });
        const held = yield* syncChoosing(w.coordinator, "mine", { select: ["guide.md"] });
        // Held, and offered for release.
        expect(held.review.unresolvedMarkers).toEqual(["guide.md"]);
        expect(held.review.released).toEqual([]);
        expect((yield* w.overleafNow).contents).toEqual({ "main.tex": "edited" });
        const sent = yield* syncChoosing(w.coordinator, "mine", {
          requestId: "request-2",
          release: ["guide.md"],
        });
        expect(sent.review.released).toEqual(["guide.md"]);
        expect(sent.review.binding.heldPaths).toEqual([]);
        expect(sent.result).toMatchObject({ publication: { _tag: "accepted" } });
        expect((yield* w.overleafNow).contents).toEqual({
          "guide.md": guide,
          "main.tex": "edited",
        });
        expect((yield* w.connection).markers).toEqual([]);
      }),
    ),
  );

  it.live("undoes a send beside a held file, never touching a file with marks", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: "git",
          synced: { "main.tex": doc("one"), "other.tex": "O", "third.tex": "T" },
          remote: { "main.tex": doc("theirs"), "other.tex": "O", "third.tex": "T" },
        });
        yield* write(w.folder, { "main.tex": doc("mine"), "other.tex": "O2", "third.tex": "T2" });
        // main.tex is merged in the editor and held; the other two are sent.
        const first = yield* syncChoosing(w.coordinator, "markers", MAIN);
        expect(first.result).toMatchObject({ publication: { _tag: "accepted", attemptNumber: 1 } });
        // Since the send, third.tex has conflict marks of its own.
        yield* write(w.folder, { "third.tex": SHORT_MARKS });
        const undone = yield* w.coordinator.undo({
          connectionId: CONNECTION,
          requestId: "undo-1",
          attemptNumber: 1,
        });
        // Only a file holding exactly what the send left is put back: never a marked one.
        expect(undone).toMatchObject({
          _tag: "undone",
          restored: ["other.tex"],
          skipped: [{ path: "third.tex", reason: "changed" }],
        });
        expect(yield* read(w.folder, "other.tex")).toBe("O");
        expect(yield* read(w.folder, "third.tex")).toBe(SHORT_MARKS);
        expect(yield* marked(w, "main.tex")).toBe(true);
        expect((yield* w.connection).markers).toEqual([
          { path: "main.tex", folderPaths: [], overleafPaths: ["main.tex"] },
        ]);
        // The undo goes out with the next sync; both marked files keep Overleaf's version.
        const next = yield* syncChoosing(w.coordinator, "mine", { requestId: "request-2" });
        expect(next.review.binding.heldPaths).toEqual(["main.tex", "third.tex"]);
        expect(next.review.outgoing).toEqual([{ kind: "modified", path: "other.tex" }]);
        expect(next.result).toMatchObject({ publication: { _tag: "accepted" } });
        expect((yield* w.overleafNow).contents).toEqual({
          "main.tex": doc("theirs"),
          "other.tex": "O",
          "third.tex": "T2",
        });
      }),
    ),
  );
});
