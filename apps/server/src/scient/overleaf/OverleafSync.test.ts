// @effect-diagnostics nodeBuiltinImport:off -- Real folders, Git and native publication.
/**
 * The step-5 service against a real local bare repository standing in for
 * Overleaf: connecting, the "only a conflict stops" sync, authority across
 * worktrees, the other-agents line, offline status, disconnect and relink.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as Effect from "effect/Effect";

import type { StoredFileIdentity } from "../workspace/PlatformFileIdentity.ts";
import { OverleafReservationOwner } from "./OverleafCoordinator.ts";
import { hasPrivateFoldersAndIdentity } from "./OverleafCoordinator.testkit.ts";
import {
  linkedPaper as linked,
  OTHER_PROJECT,
  overleafSyncWorld as world,
  PROJECT,
  read,
  runOverleafSync as run,
  TOKEN,
  write,
} from "./OverleafSync.testkit.ts";

describe.skipIf(!hasPrivateFoldersAndIdentity)("OverleafSync", () => {
  it.live("syncs both ways without a question, and reports local changes offline", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({ overleaf: { [PROJECT]: { "main.tex": "A", "other.tex": "O" } } });
        const connected = yield* w.service.connect({
          caller: w.at(w.main),
          folder: "paper",
          create: true,
          project: PROJECT,
          requestId: "connect-1",
        });
        if (connected._tag !== "connected") return yield* Effect.die(connected);
        const id = connected.connection.connectionId;
        const folder = NodePath.join(w.main, "paper");
        yield* w.service.sync({ caller: w.at(w.main), connectionId: id, requestId: "s1" });

        yield* write(folder, { "main.tex": "A, edited here" });
        yield* Effect.promise(() => NodeFSP.rm(NodePath.join(folder, "other.tex")));
        expect(yield* w.service.status({ caller: w.at(w.main), connectionId: id })).toMatchObject({
          local: { _tag: "read", changed: 1, deleted: 1 },
        });

        yield* w.collaborate(PROJECT, { "main.tex": "A", "other.tex": "O", "new.tex": "N" });
        const synced = yield* w.service.sync({
          caller: w.at(w.main),
          connectionId: id,
          requestId: "s2",
        });
        expect(synced).toMatchObject({ _tag: "synced", publication: { _tag: "accepted" } });
        expect(yield* w.overleafNow(PROJECT)).toEqual({
          "main.tex": "A, edited here",
          "new.tex": "N",
        });
        expect(yield* read(folder, "new.tex")).toBe("N");
      }),
    ),
  );

  it.live("stops only for a conflict, and nothing is applied until it is decided", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({ overleaf: { [PROJECT]: { "main.tex": "line\n" } } });
        const connected = yield* w.service.connect({
          caller: w.at(w.main),
          folder: "paper",
          create: true,
          project: PROJECT,
          requestId: "connect-1",
        });
        if (connected._tag !== "connected") return yield* Effect.die(connected);
        const id = connected.connection.connectionId;
        const folder = NodePath.join(w.main, "paper");
        yield* w.service.sync({ caller: w.at(w.main), connectionId: id, requestId: "s1" });
        yield* write(folder, { "main.tex": "mine\n" });
        yield* w.collaborate(PROJECT, { "main.tex": "theirs\n" });

        const stopped = yield* w.service.sync({
          caller: w.at(w.main),
          connectionId: id,
          requestId: "s2",
        });
        if (stopped._tag !== "needs-decision") return yield* Effect.die(stopped);
        expect(stopped.review.needsDecision).toBe(true);
        expect(yield* read(folder, "main.tex")).toBe("mine\n");
        expect(yield* w.overleafNow(PROJECT)).toEqual({ "main.tex": "theirs\n" });

        const key = stopped.review.conflicts[0]!.key;
        const decided = yield* w.service.sync({
          caller: w.at(w.main),
          connectionId: id,
          requestId: "s3",
          choices: new Map([[key, "mine"]]),
        });
        expect(decided).toMatchObject({ _tag: "synced", publication: { _tag: "accepted" } });
        expect(yield* w.overleafNow(PROJECT)).toEqual({ "main.tex": "mine\n" });
      }),
    ),
  );

  it.live("starts one new sync when Overleaf moves during the send", () =>
    run(
      Effect.gen(function* () {
        let collaborated = false;
        let moveOverleaf: Effect.Effect<void> = Effect.void;
        const w = yield* world({
          overleaf: { [PROJECT]: { "main.tex": "A", "other.tex": "O" } },
          at: (point) =>
            point === "admitting" && !collaborated
              ? Effect.suspend(() => {
                  collaborated = true;
                  return moveOverleaf;
                })
              : Effect.void,
        });
        moveOverleaf = Effect.orDie(w.collaborate(PROJECT, { "main.tex": "A", "other.tex": "O2" }));
        const connected = yield* w.service.connect({
          caller: w.at(w.main),
          folder: "paper",
          create: true,
          project: PROJECT,
          requestId: "connect-1",
        });
        if (connected._tag !== "connected") return yield* Effect.die(connected);
        const id = connected.connection.connectionId;
        const folder = NodePath.join(w.main, "paper");
        // The first sync has something to send (a new file), and Overleaf moves just
        // before it is sent: one sync covers the whole case.
        yield* write(folder, { "notes.tex": "N" });
        const synced = yield* w.service.sync({
          caller: w.at(w.main),
          connectionId: id,
          requestId: "s1",
        });
        expect(synced).toMatchObject({
          _tag: "synced",
          publication: { _tag: "accepted" },
          retried: true,
        });
        expect(yield* w.overleafNow(PROJECT)).toEqual({
          "main.tex": "A",
          "notes.tex": "N",
          "other.tex": "O2",
        });
        expect(yield* read(folder, "other.tex")).toBe("O2");
      }),
    ),
  );

  it.live("refuses overlapping folders, a second link of one project, and a busy new folder", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: { [PROJECT]: { "main.tex": "A" }, [OTHER_PROJECT]: { "b.tex": "B" } },
        });
        const connect = (folder: string, project: string, create: boolean, requestId: string) =>
          w.service.connect({ caller: w.at(w.main), folder, create, project, requestId });
        expect(yield* connect("papers/one", PROJECT, true, "c1")).toMatchObject({
          _tag: "refused",
          reason: "folder-missing",
        });
        yield* Effect.promise(() => NodeFSP.mkdir(NodePath.join(w.main, "papers")));
        expect(yield* connect("papers/one", PROJECT, true, "c2")).toMatchObject({
          _tag: "connected",
        });
        expect(yield* connect("papers", OTHER_PROJECT, false, "c3")).toMatchObject({
          _tag: "refused",
          reason: "folder-overlaps",
        });
        expect(yield* connect("papers/one/inner", OTHER_PROJECT, true, "c4")).toMatchObject({
          _tag: "refused",
          reason: "folder-overlaps",
        });
        expect(yield* connect("papers/two", PROJECT, true, "c5")).toMatchObject({
          _tag: "refused",
          reason: "project-already-linked",
        });
        yield* write(NodePath.join(w.main, "notes"), { "a.txt": "x" });
        expect(yield* connect("notes", OTHER_PROJECT, true, "c6")).toMatchObject({
          _tag: "refused",
          reason: "folder-not-empty",
        });
        // A refused new folder is not left behind.
        expect(
          yield* Effect.promise(() => NodeFSP.readdir(NodePath.join(w.main, "papers"))),
        ).toEqual(["one"]);
        expect(yield* connect("papers/two", OTHER_PROJECT, true, "c7")).toMatchObject({
          _tag: "connected",
        });
        // Another checkout of the same project may link the same Overleaf project.
        const elsewhere = yield* w.service.connect({
          caller: w.at(w.worktree),
          folder: "paper",
          create: true,
          project: PROJECT,
          requestId: "c8",
        });
        expect(elsewhere).toMatchObject({ _tag: "connected" });
        // Not an Overleaf project: a recorded refusal, never a connection.
        expect(
          yield* w.service.connect({
            caller: w.at(w.main),
            folder: "x",
            create: true,
            project: "https://evil.example/project/1",
            requestId: "c9",
          }),
        ).toMatchObject({ _tag: "refused", reason: "project-invalid" });
      }),
    ),
  );

  it.live("needs a saved token to connect or sync", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({ withToken: false });
        const refused = yield* Effect.flip(
          w.service.connect({
            caller: w.at(w.main),
            folder: "paper",
            create: true,
            project: PROJECT,
            requestId: "c1",
          }),
        );
        expect(refused).toMatchObject({
          _tag: "OverleafSyncRefusedError",
          reason: "token-missing",
        });
        expect(yield* w.service.tokenStatus).toEqual({ saved: false });
        expect(yield* Effect.flip(w.service.saveToken("olp_first half"))).toMatchObject({
          reason: "token-invalid",
        });
        yield* w.service.saveToken(` ${TOKEN} `);
        expect(yield* w.service.tokenStatus).toEqual({ saved: true });
        expect(
          yield* w.service.connect({
            caller: w.at(w.main),
            folder: "paper",
            create: true,
            project: PROJECT,
            requestId: "c1",
          }),
        ).toMatchObject({ _tag: "connected" });
      }),
    ),
  );

  it.live("acts on the linked copy from another worktree, and refuses another project", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world();
        const connected = yield* w.service.connect({
          caller: w.at(w.main),
          folder: "paper",
          create: true,
          project: PROJECT,
          requestId: "c1",
        });
        if (connected._tag !== "connected") return yield* Effect.die(connected);
        const id = connected.connection.connectionId;
        const fromWorktree = yield* w.service.sync({
          caller: w.at(w.worktree),
          connectionId: id,
          requestId: "s1",
        });
        expect(fromWorktree).toMatchObject({ _tag: "synced", linkedElsewhere: true });
        expect(yield* read(NodePath.join(w.main, "paper"), "main.tex")).toBe("from Overleaf");
        expect(yield* w.service.list(w.at(w.worktree))).toMatchObject([
          { connectionId: id, linkedHere: false },
        ]);
        expect(yield* w.service.list(w.at(w.elsewhere))).toEqual([]);
        expect(
          yield* Effect.flip(
            w.service.sync({ caller: w.at(w.elsewhere), connectionId: id, requestId: "s2" }),
          ),
        ).toMatchObject({ reason: "workspace-not-authorized" });
        // Registration changes; the folder is the same, so the link simply goes on working.
        w.bindings.set(w.main, {
          bindingId: "binding-main-2",
          hostProjectId: "project-1",
          generation: 1,
        });
        const after = yield* w.service.sync({
          caller: w.at(w.main),
          connectionId: id,
          requestId: "s4",
        });
        expect(after).toMatchObject({ _tag: "synced" });
      }),
    ),
  );

  it.live("relink belongs to the owning project only, even when its old checkout is gone", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world();
        const connected = yield* w.service.connect({
          caller: w.at(w.main),
          folder: "paper",
          create: true,
          project: PROJECT,
          requestId: "c1",
        });
        if (connected._tag !== "connected") return yield* Effect.die(connected);
        const id = connected.connection.connectionId;
        // The old checkout no longer resolves; another project tries to take the link.
        w.bindings.delete(w.main);
        yield* Effect.promise(() => NodeFSP.mkdir(NodePath.join(w.elsewhere, "paper")));
        expect(
          yield* Effect.flip(
            w.service.relink({
              caller: w.at(w.elsewhere),
              connectionId: id,
              folder: "paper",
              requestId: "m2",
            }),
          ),
        ).toMatchObject({ reason: "workspace-not-authorized" });
        // The owning project's other checkout may take it.
        yield* Effect.promise(() => NodeFSP.mkdir(NodePath.join(w.worktree, "paper")));
        expect(
          yield* w.service.relink({
            caller: w.at(w.worktree),
            connectionId: id,
            folder: "paper",
            requestId: "m3",
          }),
        ).toMatchObject({
          _tag: "done",
          connection: { checkoutRoot: w.worktree },
        });
      }),
    ),
  );

  it.live("sends nothing when the workspace's authority changes just before the send", () =>
    run(
      Effect.gen(function* () {
        let change: () => void = () => undefined;
        const w = yield* world({
          overleaf: { [PROJECT]: { "main.tex": "A" } },
          at: (point) => (point === "admitting" ? Effect.sync(() => change()) : Effect.void),
        });
        const connected = yield* w.service.connect({
          caller: w.at(w.main),
          folder: "paper",
          create: true,
          project: PROJECT,
          requestId: "c1",
        });
        if (connected._tag !== "connected") return yield* Effect.die(connected);
        const id = connected.connection.connectionId;
        yield* w.service.sync({ caller: w.at(w.main), connectionId: id, requestId: "s1" });
        yield* write(NodePath.join(w.main, "paper"), { "main.tex": "A, edited here" });
        change = () =>
          w.bindings.set(w.main, {
            bindingId: "binding-main",
            hostProjectId: "project-1",
            generation: 2,
          });
        const synced = yield* w.service.sync({
          caller: w.at(w.main),
          connectionId: id,
          requestId: "s2",
        });
        expect(synced).toMatchObject({ _tag: "synced", publication: { _tag: "not-sent" } });
        expect(yield* w.overleafNow(PROJECT)).toEqual({ "main.tex": "A" });
      }),
    ),
  );

  it.live("refuses a nested folder spelled with other letter case", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: { [PROJECT]: { "a.tex": "A" }, [OTHER_PROJECT]: { "b.tex": "B" } },
        });
        expect(
          yield* w.service.connect({
            caller: w.at(w.main),
            folder: "Papers",
            create: true,
            project: PROJECT,
            requestId: "c1",
          }),
        ).toMatchObject({ _tag: "connected" });
        yield* Effect.promise(() => NodeFSP.mkdir(NodePath.join(w.main, "Papers", "child")));
        const differentlyCasedExists = yield* Effect.promise(() =>
          NodeFSP.access(NodePath.join(w.main, "papers", "child")).then(
            () => true,
            () => false,
          ),
        );
        expect(
          yield* w.service.connect({
            caller: w.at(w.main),
            folder: "papers/child",
            create: false,
            project: OTHER_PROJECT,
            requestId: "c2",
          }),
        ).toMatchObject({
          _tag: "refused",
          // Case-sensitive volumes reject the absent spelling before checking overlap.
          reason: differentlyCasedExists ? "folder-overlaps" : "folder-missing",
        });
      }),
    ),
  );

  it.live("rechecks authority before connect creates a folder or disconnect archives", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world();
        const connected = yield* w.service.connect({
          caller: w.at(w.main),
          folder: "paper",
          create: true,
          project: PROJECT,
          requestId: "c1",
        });
        if (connected._tag !== "connected") return yield* Effect.die(connected);
        w.revoke();
        expect(
          yield* w.service.connect({
            caller: w.at(w.main),
            folder: "other",
            create: true,
            project: OTHER_PROJECT,
            requestId: "c2",
          }),
        ).toMatchObject({ _tag: "refused", reason: "authority-changed" });
        expect(yield* Effect.promise(() => NodeFSP.readdir(w.main))).not.toContain("other");
        expect(
          yield* w.service.disconnect({
            caller: w.at(w.main),
            connectionId: connected.connection.connectionId,
            requestId: "d1",
          }),
        ).toMatchObject({ _tag: "refused", reason: "authority-changed" });
        const still = yield* w.store.readConnection(connected.connection.connectionId);
        expect(still).toMatchObject({ _tag: "ready", document: { state: "active" } });
      }),
    ),
  );

  it.live("never runs a management request again whose result was not recorded", () =>
    run(
      Effect.gen(function* () {
        const w = yield* world();
        const connected = yield* w.service.connect({
          caller: w.at(w.main),
          folder: "paper",
          create: true,
          project: PROJECT,
          requestId: "c1",
        });
        if (connected._tag !== "connected") return yield* Effect.die(connected);
        const id = connected.connection.connectionId;
        // A disconnect that began and stopped before recording its result.
        yield* w.store.admitWritable;
        yield* w.store.beginReceipt({
          schemaVersion: 1,
          connectionId: id,
          requestId: "d1",
          kind: "disconnect",
          payloadDigest: NodeCrypto.createHash("sha256")
            .update(["disconnect", "binding-main"].join("\0"))
            .digest("hex"),
          operationId: "op-1",
          status: "running",
          resultCategory: null,
          createdAt: "2026-10-24T00:00:00.000Z",
          updatedAt: "2026-10-24T00:00:00.000Z",
        });
        expect(
          yield* w.service.disconnect({ caller: w.at(w.main), connectionId: id, requestId: "d1" }),
        ).toMatchObject({
          _tag: "refused",
          reason: "request-incomplete",
        });
        expect(yield* w.store.readConnection(id)).toMatchObject({ document: { state: "active" } });
        // Refused input is recorded too: the same request ID cannot be reused for other input.
        expect(
          yield* w.service.connect({
            caller: w.at(w.main),
            folder: "../bad",
            create: true,
            project: PROJECT,
            requestId: "c9",
          }),
        ).toMatchObject({ _tag: "refused", reason: "folder-invalid" });
        expect(
          yield* Effect.flip(
            w.service.connect({
              caller: w.at(w.main),
              folder: "good",
              create: true,
              project: OTHER_PROJECT,
              requestId: "c9",
            }),
          ),
        ).toMatchObject({ _tag: "OverleafRequestReusedError" });
      }),
    ),
  );

  it.live(
    "lists unreadable records with what they show, and links again once they're set aside",
    () =>
      run(
        Effect.gen(function* () {
          const w = yield* world({
            overleaf: { [PROJECT]: { "a.tex": "A" }, [OTHER_PROJECT]: { "b.tex": "B" } },
          });
          const connected = yield* w.service.connect({
            caller: w.at(w.main),
            folder: "paper",
            create: true,
            project: PROJECT,
            requestId: "c1",
          });
          if (connected._tag !== "connected") return yield* Effect.die(connected);
          const recordId = connected.connection.connectionId;
          const file = NodePath.join(w.stateRoot, "connections", `${recordId}.json`);
          const document = JSON.parse(yield* Effect.promise(() => NodeFSP.readFile(file, "utf8")));
          const folder = NodePath.join(document.checkout.canonicalRoot, "paper");
          const relink = (requestId: string) =>
            w.service.connect({
              caller: w.at(w.main),
              folder: "paper",
              create: false,
              project: PROJECT,
              requestId,
            });
          const setAside = (acceptUnfinished: boolean) =>
            w.service.setAsideUnreadable({ caller: w.at(w.main), recordId, acceptUnfinished });

          // A newer release's unfinished sync is listed as kept, and stays.
          yield* Effect.promise(() =>
            NodeFSP.writeFile(
              file,
              JSON.stringify({ ...document, schemaVersion: 99, stagingPaths: ["staged"] }),
            ),
          );
          expect(yield* relink("c2")).toMatchObject({
            _tag: "refused",
            reason: "records-unreadable",
          });
          expect(yield* w.service.unreadableRecords(w.at(w.main))).toEqual([
            {
              recordId,
              kind: "newer",
              folder,
              unfinished: true,
              holds: "checkout",
              setAside: "held",
            },
          ]);
          expect(yield* setAside(true)).toEqual({ outcome: "held" });

          // An unparseable one names nothing and can go.
          yield* Effect.promise(() => NodeFSP.writeFile(file, "{ not json"));
          expect(yield* w.service.unreadableRecords(w.at(w.main))).toEqual([
            {
              recordId,
              kind: "damaged",
              folder: null,
              unfinished: null,
              holds: "every-checkout",
              setAside: "allowed",
            },
          ]);
          expect(yield* setAside(false)).toEqual({ outcome: "set-aside" });
          expect(yield* setAside(false)).toEqual({ outcome: "gone" });
          expect(yield* w.service.unreadableRecords(w.at(w.main))).toEqual([]);
          expect(
            (yield* Effect.promise(() => NodeFSP.readdir(NodePath.join(w.stateRoot, "quarantine"))))
              .length,
          ).toBe(1);
          expect(yield* relink("c3")).toMatchObject({ _tag: "connected" });
        }),
      ),
  );

  it.live("says when it first finished an interrupted sync, and only then", () =>
    run(
      Effect.gen(function* () {
        let crash = false;
        const w = yield* world({
          overleaf: { [PROJECT]: { "main.tex": "before\n" } },
          // The process stops once the apply wrote the folder, before the record took it in.
          at: (point) => (point === "applied" && crash ? Effect.die("stopped") : Effect.void),
        });
        const connected = yield* w.service.connect({
          caller: w.at(w.main),
          folder: "paper",
          create: true,
          project: PROJECT,
          requestId: "c1",
        });
        if (connected._tag !== "connected") return yield* Effect.die(connected);
        const id = connected.connection.connectionId;
        const folder = NodePath.join(w.main, "paper");
        const first = yield* w.service.sync({
          caller: w.at(w.main),
          connectionId: id,
          requestId: "s1",
        });
        expect(first).toMatchObject({ _tag: "synced", retried: false, settled: null });
        yield* w.collaborate(PROJECT, { "main.tex": "after\n" });
        crash = true;
        const stopped = yield* Effect.exit(
          w.service.sync({ caller: w.at(w.main), connectionId: id, requestId: "s2" }),
        );
        expect(stopped._tag).toBe("Failure");
        crash = false;

        // The preview finishes the interrupted sync first, and says so.
        const previewed = yield* w.service.preview({ caller: w.at(w.main), connectionId: id });
        expect(previewed).toMatchObject({
          _tag: "review",
          settled: { outcome: "complete", markerPaths: [] },
        });
        expect(yield* read(folder, "main.tex")).toBe("after\n");
        // Nothing is left to settle: the next sync says nothing settled.
        expect(
          yield* w.service.sync({ caller: w.at(w.main), connectionId: id, requestId: "s3" }),
        ).toMatchObject({ _tag: "synced", retried: false, settled: null });
      }),
    ),
  );

  it.live("asks again when Overleaf moved after the conflict was decided", () =>
    run(
      Effect.gen(function* () {
        let moveOverleaf: Effect.Effect<void> = Effect.void;
        let armed = false;
        const w = yield* world({
          overleaf: { [PROJECT]: { "main.tex": "line\n" } },
          at: (point) =>
            point === "admitting" && armed
              ? Effect.suspend(() => {
                  armed = false;
                  return moveOverleaf;
                })
              : Effect.void,
        });
        moveOverleaf = Effect.orDie(
          w.collaborate(PROJECT, { "main.tex": "theirs-v2-unreviewed\n" }),
        );
        const connected = yield* w.service.connect({
          caller: w.at(w.main),
          folder: "paper",
          create: true,
          project: PROJECT,
          requestId: "c1",
        });
        if (connected._tag !== "connected") return yield* Effect.die(connected);
        const id = connected.connection.connectionId;
        const folder = NodePath.join(w.main, "paper");
        yield* w.service.sync({ caller: w.at(w.main), connectionId: id, requestId: "s1" });
        yield* write(folder, { "main.tex": "mine\n", "other.tex": "new" });
        yield* w.collaborate(PROJECT, { "main.tex": "theirs-v1\n" });
        const stopped = yield* w.service.sync({
          caller: w.at(w.main),
          connectionId: id,
          requestId: "s2",
        });
        if (stopped._tag !== "needs-decision") return yield* Effect.die(stopped);
        // Overleaf moves again while the decided sync is sending.
        armed = true;
        const decided = yield* w.service.sync({
          caller: w.at(w.main),
          connectionId: id,
          requestId: "s3",
          choices: new Map([[stopped.review.conflicts[0]!.key, "mine"]]),
          reviewedRemote: stopped.review.remoteTree,
        });
        // The first attempt applied the choice, then Overleaf moved while sending: the
        // result says the sync ran again, so a reader knows that attempt wrote the folder.
        expect(decided).toMatchObject({
          _tag: "needs-decision",
          review: { needsDecision: true },
          retried: true,
          settled: null,
        });
        expect((yield* w.overleafNow(PROJECT))["main.tex"]).toBe("theirs-v2-unreviewed\n");
      }),
    ),
  );

  it.live(
    "saves the folder's open editors before every operation that may write it, and stops over one that can't",
    () =>
      run(
        Effect.gen(function* () {
          const w = yield* world();
          const connected = yield* w.service.connect({
            caller: w.at(w.main),
            folder: "paper",
            create: true,
            project: PROJECT,
            requestId: "c1",
          });
          if (connected._tag !== "connected") return yield* Effect.die(connected);
          const id = connected.connection.connectionId;
          const paper = NodePath.join(w.main, "paper");
          yield* w.service.sync({ caller: w.at(w.main), connectionId: id, requestId: "s1" });
          yield* w.collaborate(PROJECT, { "main.tex": "from Overleaf, edited" });
          yield* write(paper, { "main.tex": "edited here" });
          w.editorSaves.length = 0;
          w.setEditorSave({
            _tag: "failed",
            failures: [{ path: "paper/main.tex", reason: "composing" }],
            unanswered: [{ window: "window-2", reason: "timeout" }],
          });
          const caller = w.at(w.main);
          const refusals = [
            yield* Effect.flip(w.service.sync({ caller, connectionId: id, requestId: "s2" })),
            yield* Effect.flip(w.service.preview({ caller, connectionId: id })),
            yield* Effect.flip(w.service.recover({ caller, connectionId: id })),
            yield* Effect.flip(
              w.service.restoreKept({
                caller,
                connectionId: id,
                requestId: "r1",
                applyId: "unknown",
                kept: "unknown",
                keptRevision: "unknown",
                currentRevision: null,
              }),
            ),
            yield* Effect.flip(
              w.service.undo({ caller, connectionId: id, requestId: "u1", attemptNumber: 1 }),
            ),
          ];
          for (const refused of refusals) {
            expect(refused).toMatchObject({
              _tag: "OverleafEditorUnsavedError",
              failures: [{ path: "paper/main.tex", reason: "composing" }],
              unanswered: [{ window: "window-2", reason: "timeout" }],
            });
            expect(refused.message).toContain("paper/main.tex (composing)");
          }
          // Each asked every window to save the linked folder, and changed nothing.
          expect(w.editorSaves).toEqual(
            Array.from({ length: 5 }, () => ({ checkoutRoot: w.main, folder: "paper" })),
          );
          expect(yield* read(paper, "main.tex")).toBe("edited here");
          expect(yield* w.overleafNow(PROJECT)).toEqual({ "main.tex": "from Overleaf, edited" });
          expect(yield* w.service.status({ caller, connectionId: id })).toMatchObject({
            busy: false,
          });

          // The save runs inside the operation's hold on the link: a relink can't move
          // the folder between the save and the operation's own reads.
          let relink: unknown = null;
          w.setEditorSave(
            { _tag: "saved" },
            Effect.flip(
              w.service
                .relink({ caller, connectionId: id, folder: "paper", requestId: "l1" })
                .pipe(Effect.provideService(OverleafReservationOwner, null)),
            ).pipe(
              Effect.tap((error) => Effect.sync(() => (relink = error))),
              Effect.ignore,
            ),
          );
          // Nothing ran for the refused request, so the same request now syncs.
          const synced = yield* w.service.sync({ caller, connectionId: id, requestId: "s2" });
          expect(synced).toMatchObject({ _tag: "needs-decision" });
          expect(relink).toMatchObject({ _tag: "OverleafOperationActiveError" });
        }),
      ),
  );

  it.live(
    "undo saves editors, puts back what a send changed, syncs it, and leaves a file edited since",
    () =>
      run(
        Effect.gen(function* () {
          const w = yield* world({ overleaf: { [PROJECT]: { "main.tex": "A" } } });
          const connected = yield* w.service.connect({
            caller: w.at(w.main),
            folder: "paper",
            create: true,
            project: PROJECT,
            requestId: "c1",
          });
          if (connected._tag !== "connected") return yield* Effect.die(connected);
          const id = connected.connection.connectionId;
          const caller = w.at(w.main);
          const paper = NodePath.join(w.main, "paper");
          yield* w.service.sync({ caller, connectionId: id, requestId: "s1" });
          yield* write(paper, { "main.tex": "older branch", "notes.tex": "N" });
          const sent = yield* w.service.sync({ caller, connectionId: id, requestId: "s2" });
          if (sent._tag !== "synced" || sent.publication._tag !== "accepted")
            return yield* Effect.die(sent);
          const attemptNumber = sent.publication.attemptNumber;
          expect(yield* w.service.undoableSends({ caller, connectionId: id })).toEqual([
            {
              attemptNumber,
              recordedAt: expect.any(String),
              changes: [
                { kind: "modified", path: "main.tex" },
                { kind: "added", path: "notes.tex" },
              ],
            },
          ]);
          // Edited since that send: left as it is, and sent as an ordinary change.
          yield* write(paper, { "notes.tex": "N, edited since" });
          w.editorSaves.length = 0;

          const undone = yield* w.service.undo({
            caller,
            connectionId: id,
            requestId: "u1",
            attemptNumber,
          });
          expect(undone).toMatchObject({
            _tag: "undone",
            restored: ["main.tex"],
            removed: [],
            recreated: [],
            skipped: [{ path: "notes.tex", reason: "changed" }],
            adopted: { outcome: "complete" },
            sync: { _tag: "synced", publication: { _tag: "accepted" } },
          });
          expect(w.editorSaves).toEqual([{ checkoutRoot: w.main, folder: "paper" }]);
          expect(yield* read(paper, "main.tex")).toBe("A");
          expect(yield* w.overleafNow(PROJECT)).toEqual({
            "main.tex": "A",
            "notes.tex": "N, edited since",
          });
          // A repeated request applies and syncs nothing again.
          expect(
            yield* w.service.undo({ caller, connectionId: id, requestId: "u1", attemptNumber }),
          ).toMatchObject({ _tag: "duplicate" });
          // Only an accepted send that is still recorded can be undone.
          expect(
            yield* w.service.undo({ caller, connectionId: id, requestId: "u2", attemptNumber: 99 }),
          ).toEqual({ _tag: "not-eligible", reason: "not-recorded" });
        }),
      ),
  );

  it.live("an undo that stops partway sends nothing until a sync is asked for", () => {
    let race = false;
    return run(
      Effect.gen(function* () {
        const w = yield* world({
          overleaf: { [PROJECT]: { "main.tex": "A", "other.tex": "O" } },
          // Another writer changes main.tex just before the undo's step writes it.
          beforeStep: async (path, folder) => {
            if (!race || path !== "main.tex") return;
            race = false;
            await NodeFSP.writeFile(NodePath.join(folder, path), "C");
          },
        });
        const caller = w.at(w.main);
        const connected = yield* w.service.connect({
          caller,
          folder: "paper",
          create: true,
          project: PROJECT,
          requestId: "c1",
        });
        if (connected._tag !== "connected") return yield* Effect.die(connected);
        const id = connected.connection.connectionId;
        const paper = NodePath.join(w.main, "paper");
        yield* w.service.sync({ caller, connectionId: id, requestId: "s1" });
        yield* write(paper, { "main.tex": "B" });
        yield* w.service.sync({ caller, connectionId: id, requestId: "s2" });
        yield* write(paper, { "main.tex": "B2", "other.tex": "O2" });
        const sent = yield* w.service.sync({ caller, connectionId: id, requestId: "s3" });
        if (sent._tag !== "synced" || sent.publication._tag !== "accepted")
          return yield* Effect.die(sent);
        race = true;
        const undone = yield* w.service.undo({
          caller,
          connectionId: id,
          requestId: "u1",
          attemptNumber: sent.publication.attemptNumber,
        });
        expect(undone).toMatchObject({
          _tag: "undone",
          adopted: { outcome: "attention" },
          sync: { _tag: "not-synced", reason: "undo-incomplete" },
        });
        expect(yield* read(paper, "main.tex")).toBe("C");
        expect(yield* read(paper, "other.tex")).toBe("O");
        // Nothing of the partial undo, or of the other writer's edit, was sent.
        expect(yield* w.overleafNow(PROJECT)).toEqual({ "main.tex": "B2", "other.tex": "O2" });
      }),
    );
  });
});

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux" || !hasPrivateFoldersAndIdentity)(
  "a Linux link recorded before generations were read",
  () => {
    it.live("still matches its folder and is given the folder's generation", () =>
      run(
        Effect.gen(function* () {
          const w = yield* world();
          const connectionId = yield* linked(w);
          const caller = w.at(w.main);
          const strip = (identity: StoredFileIdentity): StoredFileIdentity => {
            if (identity.platform !== "linux") return identity;
            const { generation: _, ...legacy } = identity;
            return legacy;
          };
          const before = yield* w.store.readConnection(connectionId);
          if (before._tag !== "ready") return yield* Effect.die(before);
          const document = before.document;
          expect(document.folder.identity).toMatchObject({ generation: expect.any(String) });
          yield* w.store.replaceConnection({
            expectedRevision: document.revision,
            next: {
              ...document,
              revision: document.revision + 1,
              checkout: { ...document.checkout, identity: strip(document.checkout.identity) },
              folder: { ...document.folder, identity: strip(document.folder.identity) },
            },
          });
          expect(yield* w.service.status({ caller, connectionId })).toMatchObject({
            availability: "ready",
          });
          yield* w.service.recordGenerations;
          const after = yield* w.store.readConnection(connectionId);
          if (after._tag !== "ready") return yield* Effect.die(after);
          expect(after.document.checkout.identity).toEqual(document.checkout.identity);
          expect(after.document.folder.identity).toEqual(document.folder.identity);
        }),
      ),
    );
  },
);
