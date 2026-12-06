import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-git-vcs-driver-scient-test-",
});
const layerTest = GitVcsDriver.layer.pipe(
  Layer.provideMerge(layerServerConfig),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.layer(layerTest)("branch change totals", (it) => {
  // Git ends a porcelain fetch with `maintenance run --auto`, detached by default: outside the
  // server's process group, it survives a quit, and on some Git versions several repack one
  // repository at once. The repository below would repack on its next fetch (two packs, limit
  // one), with maintenance in the foreground so Git's trace shows it.
  it.effect("automatic ref refreshes start no Git maintenance", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const git = (cwd: string, args: ReadonlyArray<string>) =>
        driver.execute({ operation: "GitVcsDriver.test.git", cwd, args, timeoutMs: 10_000 });
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "git-fetch-maintenance-" });
      const origin = path.join(root, "origin.git");
      const cwd = path.join(root, "work");
      yield* git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
      yield* git(root, ["init", "--quiet", "--initial-branch=main", cwd]);
      yield* git(cwd, ["config", "user.email", "test@test.com"]);
      yield* git(cwd, ["config", "user.name", "Test"]);
      yield* git(cwd, ["remote", "add", "origin", origin]);
      for (const name of ["first", "second"]) {
        yield* fs.writeFileString(path.join(cwd, name), `${name}\n`);
        yield* git(cwd, ["add", name]);
        yield* git(cwd, ["-c", "maintenance.auto=false", "commit", "--quiet", "-m", name]);
        yield* git(cwd, ["-c", "maintenance.auto=false", "repack", "-d", "-q"]);
      }
      yield* git(cwd, ["push", "--quiet", "origin", "main"]);
      yield* git(cwd, ["config", "gc.autoPackLimit", "1"]);
      yield* git(cwd, ["config", "maintenance.autoDetach", "false"]);
      yield* git(cwd, ["config", "gc.autoDetach", "false"]);

      const trace = path.join(root, "trace2.jsonl");
      const env = yield* HostProcess.Environment;
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const previous = env.GIT_TRACE2_EVENT;
          env.GIT_TRACE2_EVENT = trace;
          return previous;
        }),
        (previous) =>
          Effect.sync(() => {
            if (previous === undefined) delete env.GIT_TRACE2_EVENT;
            else env.GIT_TRACE2_EVENT = previous;
          }),
      );

      assert.isNotNull(yield* driver.fetchWorktreeBaseCommit({ cwd, refName: "origin/main" }));
      yield* driver.fetchRemoteTrackingBranch({ cwd, remoteName: "origin", remoteBranch: "main" });

      const events = (yield* fs.readFileString(trace))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { event?: string; argv?: ReadonlyArray<string> });
      const fetches = events.filter(
        (event) => event.event === "start" && event.argv?.includes("fetch"),
      );
      const maintenance = events.filter(
        (event) =>
          (event.event === "start" || event.event === "child_start") &&
          event.argv?.some((arg) => ["maintenance", "gc", "repack"].includes(arg)),
      );
      assert.isAtLeast(fetches.length, 2);
      assert.deepStrictEqual(
        maintenance.map((event) => event.argv),
        [],
      );
    }),
  );
});
