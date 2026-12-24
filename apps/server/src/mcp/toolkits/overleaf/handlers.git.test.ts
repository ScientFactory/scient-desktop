// oxlint-disable effecttsgo/node-builtin-import -- Real folders, Git and native publication.
/**
 * The Overleaf tools over the real step-5 service and a real local bare
 * repository standing in for Overleaf: settle a conflict and list kept copies,
 * saving the linked folder's editors first.
 */
import * as NodePath from "node:path";

import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as AgentInvocationContext from "../../../scient/operations/AgentInvocationContext.ts";
import { hasPrivateFoldersAndIdentity } from "../../../scient/overleaf/OverleafCoordinator.testkit.ts";
import { OverleafSync } from "../../../scient/overleaf/OverleafSync.ts";
import {
  overleafSyncWorld,
  PROJECT,
  read,
  runOverleafSync,
  write,
} from "../../../scient/overleaf/OverleafSync.testkit.ts";
import { overleafKeptCopiesForInvocation, overleafSyncForInvocation } from "./handlers.ts";

const asThread = (threadId: string) =>
  AgentInvocationContext.AgentInvocationContext.of({
    providerSessionId: `session-${threadId}`,
    providerInstanceId: ProviderInstanceId.make("codex"),
    environmentId: EnvironmentId.make("environment-1"),
    threadId: ThreadId.make(threadId),
    issuedAt: 1,
    capabilities: new Set(["documents:build"]),
  });

/**
 * A thread in the main checkout and one in a worktree of the same project, the
 * tools over the real service, and the paper linked and brought in through the
 * service itself (the connect tool has its own test), so each test spends its
 * real Git round trips on what it checks.
 */
const connectedPaper = Effect.gen(function* () {
  const w = yield* overleafSyncWorld({ overleaf: { [PROJECT]: { "main.tex": "line\n" } } });
  w.threadRoots.set("main-thread", w.main);
  w.threadRoots.set("worktree-thread", w.worktree);
  const as =
    (threadId: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(AgentInvocationContext.AgentInvocationContext, asThread(threadId)),
        Effect.provideService(OverleafSync, w.service),
      );
  const folder = NodePath.join(w.main, "paper");
  const connected = yield* w.service.connect({
    caller: w.at(w.main),
    folder: "paper",
    create: true,
    project: PROJECT,
    requestId: "c1",
  });
  if (connected._tag !== "connected") return yield* Effect.die(connected);
  const connectionId = connected.connection.connectionId;
  yield* w.service.sync({ caller: w.at(w.main), connectionId, requestId: "s1" });
  expect(yield* read(folder, "main.tex")).toBe("line\n");
  w.editorSaves.length = 0;
  return { w, as, folder, connectionId };
});

describe.skipIf(!hasPrivateFoldersAndIdentity)("Overleaf tools over real Git", () => {
  it.live("stops for a conflict, then settles it with the reviewed choice", () =>
    runOverleafSync(
      Effect.gen(function* () {
        const { w, as, folder, connectionId } = yield* connectedPaper;
        // Edits on both sides: the sync stops on the conflict and changes nothing.
        yield* write(folder, { "main.tex": "mine\n" });
        yield* w.collaborate(PROJECT, { "main.tex": "theirs\n" });
        const stopped = yield* overleafSyncForInvocation({ connectionId }).pipe(as("main-thread"));
        if (stopped.result._tag !== "needs-decision") return yield* Effect.die(stopped);
        const reviewedRemote = stopped.result.review.remoteTree;
        const key = stopped.result.review.conflicts[0]!.key;
        expect(stopped.lines[0]).toBe(
          "Stopped at a conflict before applying this review: none of its changes were applied or sent.",
        );
        expect(stopped.lines[1]).toContain(`reviewedRemote ${reviewedRemote}`);
        expect(
          stopped.lines.some((line) => line.startsWith(`- key ${key}: main.tex; allowed:`)),
        ).toBe(true);
        expect(yield* read(folder, "main.tex")).toBe("mine\n");
        expect(yield* w.overleafNow(PROJECT)).toEqual({ "main.tex": "theirs\n" });

        const settled = yield* overleafSyncForInvocation({
          connectionId,
          choices: [{ key, choice: "theirs" }],
          reviewedRemote,
        }).pipe(as("main-thread"));
        expect(settled.result).toMatchObject({ _tag: "synced" });
        expect(settled.lines[0]).toBe("1 file came in from Overleaf: main.tex.");
        expect(yield* read(folder, "main.tex")).toBe("theirs\n");
        // Taking Overleaf's version kept this computer's as a copy.
        const kept = yield* overleafKeptCopiesForInvocation({ connectionId }).pipe(
          as("main-thread"),
        );
        expect(kept.copies.map((copy) => copy.relativePath)).toEqual(["main.tex"]);
        expect(kept.lines[0]).toBe("1 kept copy:");

        // Both syncs saved the linked folder's editors first; listing kept copies reads only.
        expect(w.editorSaves).toEqual(
          Array.from({ length: 2 }, () => ({ checkoutRoot: w.main, folder: "paper" })),
        );
      }),
    ),
  );
});
