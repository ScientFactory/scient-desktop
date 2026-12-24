import { assert, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { VcsExecutableUnavailableError } from "@t3tools/contracts/vcs";

import * as ServerConfig from "../config.ts";
import * as GitManager from "./GitManager.ts";
import * as GitWorkflowService from "./GitWorkflowService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";

// regression: 278d31880d9 support environments without Git (#309)
it.effect("reports missing Git as an available non-repository workspace", () => {
  const localStatus = vi.fn();
  const remoteStatus = vi.fn();
  const status = vi.fn();
  const missingGit = new VcsExecutableUnavailableError({
    operation: "GitVcsDriver.detectRepository",
    kind: "git",
    command: "git",
    cwd: "/workspace",
  });
  const testLayer = GitWorkflowService.layer.pipe(
    Layer.provide(
      Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({
        detect: () => Effect.fail(missingGit),
      }),
    ),
    Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
    Layer.provide(
      Layer.mock(GitManager.GitManager)({
        localStatus,
        remoteStatus,
        status,
      }),
    ),
  );

  return Effect.gen(function* () {
    const workflow = yield* GitWorkflowService.GitWorkflowService;
    const local = yield* workflow.localStatus({ cwd: "/workspace" });
    const remote = yield* workflow.remoteStatus({ cwd: "/workspace" });
    const full = yield* workflow.status({ cwd: "/workspace" });

    expect(local).toMatchObject({ gitAvailability: "missing", isRepo: false });
    assert.isNull(remote);
    expect(full).toMatchObject({ gitAvailability: "missing", isRepo: false });
    assert.equal(localStatus.mock.calls.length, 0);
    assert.equal(remoteStatus.mock.calls.length, 0);
    assert.equal(status.mock.calls.length, 0);
  }).pipe(Effect.provide(testLayer.pipe(Layer.provideMerge(NodeServices.layer))));
});

it.effect("says a folder outside any repository has none when a Git command needs one", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const cwd = yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-plain-folder-" }),
    );
    const workflow = yield* GitWorkflowService.GitWorkflowService;
    const error = yield* workflow.hasCommit({ cwd, refName: "HEAD" }).pipe(Effect.flip);
    assert.include(error.detail, `No supported VCS repository was detected at ${cwd}.`);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      GitWorkflowService.layerGitOnly.pipe(
        Layer.provide(VcsDriverRegistry.layer),
        Layer.provideMerge(GitVcsDriver.layer),
        Layer.provideMerge(VcsProcess.layer),
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-plain-folder-" }).pipe(
            Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);
