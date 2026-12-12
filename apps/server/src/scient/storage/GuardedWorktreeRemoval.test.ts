import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../../config.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { makeCheckoutBarrier } from "../workspace/CheckoutBarrier.ts";
import { removeGuardedCheckout } from "./GuardedWorktreeRemoval.ts";

const layer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "guarded-removal-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const root = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "guarded-removal-" }),
  );
  const command = (cwd: string, args: ReadonlyArray<string>) =>
    git.execute({ operation: "test", cwd, args: [...args] });
  const repository = Effect.fnUntraced(function* (name: string) {
    const folder = path.join(root, name);
    yield* fs.makeDirectory(folder, { recursive: true });
    yield* command(folder, ["init", "-b", "main"]);
    yield* command(folder, ["config", "user.email", "cleanup@example.test"]);
    yield* command(folder, ["config", "user.name", "Cleanup test"]);
    yield* fs.writeFileString(path.join(folder, "tracked.txt"), `${name}\n`);
    yield* command(folder, ["add", "."]);
    yield* command(folder, ["commit", "-m", "initial"]);
    return folder;
  });
  return { fs, path, root, command, execute: git.execute, repository };
});

// Moved down from storageCleanup.test.ts: the guard that keeps cleanup from deleting another
// repository's worktree that now sits at a task checkout's recorded path.
it.effect("keeps another repository's worktree found at a recorded checkout's path", () =>
  Effect.gen(function* () {
    const { fs, path, root, command, execute, repository } = yield* fixture;
    const recorded = yield* repository("recorded");
    const unrelated = yield* repository("unrelated");
    const checkout = path.join(root, "task", "web");
    // Clean and on the thread's branch name, but a worktree of the unrelated repository.
    yield* command(unrelated, ["worktree", "add", "-b", "task", checkout]);
    let removed = false;

    const reason = yield* removeGuardedCheckout(
      makeCheckoutBarrier(),
      execute,
      { worktreePath: checkout, repositoryPath: recorded },
      () =>
        Effect.sync(() => {
          removed = true;
          return null;
        }),
    );

    assert.strictEqual(reason, `it is not a Git worktree of ${recorded}`);
    assert.isFalse(removed);
    assert.strictEqual(yield* fs.readFileString(path.join(checkout, "tracked.txt")), "unrelated\n");
  }).pipe(Effect.provide(layer)),
);

it.effect("removes a worktree registered in the recorded repository", () =>
  Effect.gen(function* () {
    const { path, root, command, execute, repository } = yield* fixture;
    const recorded = yield* repository("recorded");
    const checkout = path.join(root, "task", "api");
    yield* command(recorded, ["worktree", "add", "-b", "task", checkout]);
    let removedFrom: string | null = null;

    const reason = yield* removeGuardedCheckout(
      makeCheckoutBarrier(),
      execute,
      { worktreePath: checkout, repositoryPath: recorded },
      (repositoryPath) =>
        Effect.sync(() => {
          removedFrom = repositoryPath;
          return null;
        }),
    );

    assert.isNull(reason);
    assert.strictEqual(removedFrom, recorded);
  }).pipe(Effect.provide(layer)),
);
