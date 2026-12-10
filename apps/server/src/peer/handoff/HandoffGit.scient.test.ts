import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as HandoffGit from "./HandoffGit.ts";

// A handoff never treats a broken checkout as a plain project folder, and moves a nested one.

const layer = HandoffGit.layer.pipe(
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

const sh = (cwd: string, args: ReadonlyArray<string>) =>
  VcsProcess.VcsProcess.pipe(
    Effect.flatMap((processes) =>
      processes.run({
        operation: "HandoffGit.scient.test",
        command: "git",
        cwd,
        args,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      }),
    ),
    Effect.map((result) => result.stdout.trim()),
    Effect.orDie,
  );

/** An origin with one commit on main, and the laptop's and the box's clones of it. */
const repos = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-handoff-git-" });
  const origin = path.join(root, "origin.git");
  const seed = path.join(root, "seed");
  yield* fileSystem.makeDirectory(seed);
  yield* sh(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  yield* sh(seed, ["init", "--quiet", "--initial-branch=main"]);
  yield* fileSystem.writeFileString(path.join(seed, "app.ts"), "export const version = 1;\n");
  yield* sh(seed, ["add", "."]);
  yield* sh(seed, ["commit", "--quiet", "-m", "start"]);
  yield* sh(seed, ["remote", "add", "origin", origin]);
  yield* sh(seed, ["push", "--quiet", "origin", "main"]);
  const laptop = path.join(root, "laptop");
  const box = path.join(root, "box");
  yield* sh(root, ["clone", "--quiet", origin, laptop]);
  yield* sh(root, ["clone", "--quiet", origin, box]);
  const outDir = path.join(root, "out");
  yield* fileSystem.makeDirectory(outDir);
  return { root, laptop, box, outDir };
});

const workOnLaptop = (laptop: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* sh(laptop, ["checkout", "--quiet", "-b", "fix/login"]);
    yield* fileSystem.writeFileString(path.join(laptop, "app.ts"), "export const version = 2;\n");
    yield* sh(laptop, ["commit", "--quiet", "-am", "unpushed: bump version"]);
    yield* fileSystem.writeFileString(path.join(laptop, "new.ts"), "export const fresh = true;\n");
    yield* sh(laptop, ["add", "new.ts"]);
  });

it.layer(layer)("HandoffGit (Scient)", (it) => {
  it.effect("refuses a checkout with an inaccessible Git directory", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const handoff = yield* HandoffGit.HandoffGit;
        const cwd = yield* fs.makeTempDirectoryScoped();
        yield* fs.writeFileString(path.join(cwd, ".git"), "gitdir: missing-checkout\n");
        const failure = yield* handoff
          .pack({ cwd, handoffId: "broken", outDir: cwd })
          .pipe(Effect.flip);
        assert.strictEqual(failure._tag, "HandoffGitStepError");
        assert.strictEqual(failure.message, "Could not read the project's Git checkout.");
      }),
    ),
  );
  it.effect("moves a project inside a larger checkout into one inside a larger checkout", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const handoff = yield* HandoffGit.HandoffGit;
        const { laptop, box, outDir, root } = yield* repos;
        yield* workOnLaptop(laptop);
        yield* fs.makeDirectory(path.join(laptop, "subproject"));
        yield* fs.writeFileString(path.join(laptop, "subproject", "plan.md"), "# plan\n");
        yield* fs.makeDirectory(path.join(box, "subproject"));
        const packed = yield* handoff.pack({
          cwd: path.join(laptop, "subproject"),
          handoffId: "nested",
          outDir,
        });
        const worktree = path.join(root, "nested-worktree");
        yield* handoff.apply({
          repoRoot: path.join(box, "subproject"),
          worktreePath: worktree,
          handoffId: "nested",
          bundlePath: packed.bundlePath,
          branch: packed.branch,
          tip: packed.tip,
          snapshot: packed.snapshot,
        });
        assert.strictEqual(
          yield* fs.readFileString(path.join(worktree, "subproject", "plan.md")),
          "# plan\n",
        );
        assert.strictEqual(
          yield* fs.readFileString(path.join(worktree, "app.ts")),
          "export const version = 2;\n",
        );
        assert.strictEqual(
          yield* fs.readFileString(path.join(worktree, "new.ts")),
          "export const fresh = true;\n",
        );
        assert.strictEqual(yield* sh(worktree, ["branch", "--show-current"]), "fix/login");
      }),
    ),
  );
  it.effect("refuses a folder outside Git only while a tracked repository has changes", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const handoff = yield* HandoffGit.HandoffGit;
        const { laptop, outDir, root } = yield* repos;
        const cwd = path.join(root, "notes");
        yield* fs.makeDirectory(cwd);
        const trackedFolders = [{ path: laptop, name: "app" }];
        yield* fs.writeFileString(path.join(laptop, "app.ts"), "export const version = 2;\n");
        const changed = yield* handoff
          .pack({ cwd, handoffId: "plain", outDir, trackedFolders })
          .pipe(Effect.flip);
        assert.include(changed.message, "Tracked repository app has uncommitted changes");
        yield* sh(laptop, ["checkout", "--quiet", "--", "app.ts"]);
        const clean = yield* handoff
          .pack({ cwd, handoffId: "plain", outDir, trackedFolders })
          .pipe(Effect.flip);
        assert.strictEqual(clean._tag, "HandoffNotARepositoryError");
      }),
    ),
  );
});
