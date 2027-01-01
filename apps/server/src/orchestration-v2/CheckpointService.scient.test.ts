import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CheckpointRef,
  CheckpointScopeId,
  CommandId,
  NodeId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2CheckpointScope } from "@t3tools/contracts/orchestrationV2";
import { VcsProcessExitError, VcsProcessTimeoutError } from "@t3tools/contracts/vcs";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import { CheckoutBarrier, makeCheckoutBarrier } from "../scient/workspace/CheckoutBarrier.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";

it.effect(
  "a second rewind request preserves both new edits and the failed request’s recovery snapshot",
  () => {
    const targets = ["first", "second"].map((name) => ({
      scope: { id: CheckpointScopeId.make(`checkpoint-scope:retry:${name}`), cwd: `/repo/${name}` },
      checkpoint: {
        ordinalWithinScope: 1,
        ref: CheckpointRef.make(`refs/scient/test/retry/${name}`),
        status: "ready" as const,
      },
    }));
    const failure = new VcsProcessTimeoutError({
      operation: "test.restore",
      command: "git",
      cwd: "/repo",
      timeoutMs: 30000,
    });
    // Each folder's files, and each snapshot of them, as one string.
    const folders = new Map([
      ["/repo/first", "first before"],
      ["/repo/second", "second before"],
    ]);
    const refs = new Map(
      targets.map((target) => [
        `${target.scope.cwd} ${target.checkpoint.ref}`,
        `${target.scope.cwd} target`,
      ]),
    );
    const isTarget = (ref: string) => targets.some((target) => target.checkpoint.ref === ref);
    // The second folder's rewind always fails; the first time, so does putting the first one back.
    let firstPutBackFails = true;
    let firstRestored = Deferred.makeUnsafe<void>();
    const layerTest = CheckpointService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          NodeServices.layer,
          // These fictional folders are separate checkouts. On disk both resolve to the same root.
          Layer.succeed(
            CheckoutBarrier,
            makeCheckoutBarrier((path) => Effect.succeed({ root: path, keys: [path] })),
          ),
          Layer.mock(WorkspaceFolders.WorkspaceFolders)({
            forThread: () => Effect.succeed({ folders: [], extraRoots: [] }),
            submodules: () => Effect.succeed([]),
          }),
          Layer.mock(CheckpointStore.CheckpointStore)({
            hasCheckpointRef: (input) =>
              Effect.sync(() => refs.has(`${input.cwd} ${input.checkpointRef}`)),
            listCheckpointRefs: ({ cwd, prefix }) =>
              Effect.sync(() =>
                [...refs.keys()]
                  .filter((key) => key.startsWith(`${cwd} ${prefix}`))
                  .map((key) => ({
                    checkpointRef: CheckpointRef.make(key.slice(cwd.length + 1)),
                    committedAtSeconds: 0,
                  })),
              ),
            captureCheckpoint: (input) =>
              Effect.sync(() => {
                refs.set(`${input.cwd} ${input.checkpointRef}`, folders.get(input.cwd)!);
                return null;
              }),
            prepareRestore: () => Effect.undefined,
            restoreCheckpoint: (input) => {
              if (input.cwd === "/repo/second" && isTarget(input.checkpointRef)) {
                // Concurrent restores must reach the state that needs rolling back on both attempts.
                return Deferred.await(firstRestored).pipe(Effect.andThen(Effect.fail(failure)));
              }
              if (
                input.cwd === "/repo/first" &&
                !isTarget(input.checkpointRef) &&
                firstPutBackFails
              ) {
                return Effect.fail(failure);
              }
              return Effect.sync(() => {
                const files = refs.get(`${input.cwd} ${input.checkpointRef}`);
                if (files === undefined) return false;
                folders.set(input.cwd, files);
                if (input.cwd === "/repo/first" && isTarget(input.checkpointRef)) {
                  Deferred.doneUnsafe(firstRestored, Effect.void);
                }
                return true;
              });
            },
            saveIndex: () => Effect.succeed(Effect.void),
            deleteCheckpointRefs: (input) =>
              Effect.sync(() => {
                for (const ref of input.checkpointRefs) refs.delete(`${input.cwd} ${ref}`);
              }),
          }),
        ),
      ),
      Layer.provideMerge(NodeCrypto.layer),
    );
    const kept = () =>
      [...refs].filter(([key]) => key.startsWith("/repo/first ") && !isTarget(key.split(" ")[1]!));
    return Effect.gen(function* () {
      const checkpoints = yield* CheckpointService.CheckpointServiceV2;
      const rewind = (id: string) =>
        checkpoints.restore({
          requestId: CommandId.make(id),
          targets,
          scopes: targets.map((target) => target.scope),
        });

      assert.strictEqual((yield* Effect.result(rewind("first")))._tag, "Failure");
      // The first folder was left rewound, with its snapshot kept.
      assert.strictEqual(folders.get("/repo/first"), "/repo/first target");
      assert.deepEqual(
        kept().map(([, files]) => files),
        ["first before"],
      );

      // The user edits the first folder, then tries again; this time it can be put back.
      folders.set("/repo/first", "first edited");
      firstPutBackFails = false;
      firstRestored = yield* Deferred.make<void>();
      assert.strictEqual((yield* Effect.result(rewind("second")))._tag, "Failure");

      assert.strictEqual(folders.get("/repo/first"), "first edited");
      assert.strictEqual(folders.get("/repo/second"), "second before");
      // The earlier attempt's snapshot is still the only copy of how the folder was before it.
      assert.deepEqual(
        kept().map(([, files]) => files),
        ["first before"],
      );
    }).pipe(Effect.provide(layerTest));
  },
);

it.effect(
  "a run snapshot whose diff failed or had no earlier snapshot leaves its changes unknown",
  () => {
    const scope: OrchestrationV2CheckpointScope = {
      id: CheckpointScopeId.make("checkpoint-scope:changes-known"),
      threadId: ThreadId.make("thread:changes-known"),
      runId: RunId.make("run:changes-known:1"),
      nodeId: NodeId.make("node:changes-known:1"),
      parentScopeId: null,
      providerThreadId: ProviderThreadId.make("provider-thread:changes-known"),
      kind: "root_run",
      ordinalWithinParent: 0,
      advancesAppRunCount: true,
      cwd: "/repo/changes-known",
      createdAt: DateTime.makeUnsafe("2026-11-21T00:00:00.000Z"),
    };
    const captureWith = (store: {
      readonly previousExists: boolean;
      readonly diff: "fails" | "empty";
    }) =>
      Effect.gen(function* () {
        const checkpoints = yield* CheckpointService.CheckpointServiceV2;
        return yield* checkpoints.capture({
          scope,
          runId: scope.runId!,
          nodeId: scope.nodeId!,
          ordinalWithinScope: 1,
          appRunOrdinal: 1,
          capturedAt: scope.createdAt,
        });
      }).pipe(
        Effect.provide(
          CheckpointService.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                IdAllocator.layer,
                NodeServices.layer,
                Layer.mock(WorkspaceFolders.WorkspaceFolders)({
                  forThread: () => Effect.succeed({ folders: [], extraRoots: [] }),
                  submodules: () => Effect.succeed([]),
                }),
                Layer.mock(CheckpointStore.CheckpointStore)({
                  isGitRepository: () => Effect.succeed(true),
                  // A capture reads the previous checkpoint itself: null when there is none.
                  captureCheckpoint: () =>
                    Effect.succeed(
                      store.previousExists
                        ? {
                            from: "previous",
                            to: "current",
                            fromCapturedAt: DateTime.formatIso(scope.createdAt),
                            startHead: "head",
                            endHead: "head",
                            unchanged: false,
                          }
                        : null,
                    ),
                  hasCheckpointRef: () => Effect.succeed(store.previousExists),
                  diffCheckpoints: ({ cwd }) =>
                    store.diff === "empty"
                      ? Effect.succeed("")
                      : Effect.fail(
                          new VcsProcessExitError({
                            operation: "test.diff",
                            command: "git",
                            cwd,
                            exitCode: 128,
                            detail: "fatal: unable to read tree",
                          }),
                        ),
                  listAuthoredPaths: () => Effect.succeed(null),
                }),
              ),
            ),
            Layer.provideMerge(NodeCrypto.layer),
          ),
        ),
      );
    return Effect.gen(function* () {
      const compared = yield* captureWith({ previousExists: true, diff: "empty" });
      const diffFailed = yield* captureWith({ previousExists: true, diff: "fails" });
      const nothingToCompare = yield* captureWith({ previousExists: false, diff: "empty" });

      // All three look the same by their file lists; only the first was compared.
      for (const checkpoint of [compared, diffFailed, nothingToCompare]) {
        assert.strictEqual(checkpoint.status, "ready");
        assert.deepEqual(checkpoint.files, []);
      }
      assert.strictEqual(compared.changesKnown, true);
      assert.strictEqual(diffFailed.changesKnown, undefined);
      assert.strictEqual(nothingToCompare.changesKnown, undefined);
    });
  },
);
