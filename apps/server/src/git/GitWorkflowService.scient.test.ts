import { assert, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { VcsExecutableUnavailableError } from "@t3tools/contracts";

import * as GitManager from "./GitManager.ts";
import * as GitWorkflowService from "./GitWorkflowService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";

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
