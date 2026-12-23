import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  ThreadId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Sqlite from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { OrchestratorV2 } from "./Orchestrator.ts";
import { makeSweep, transition } from "./GithubRunWatch.ts";
import { parseRunUrl } from "./githubRunUrl.ts";

const url = "https://github.com/org/repo/actions/runs/51310046789";
const run = { headSha: "a".repeat(40), attempt: 1, status: "completed", conclusion: "success" };
const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("No sessions expected"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layer = Layer.mergeAll(
  NodeCrypto.layer,
  Sqlite.layerMemory,
  ProviderReplayHarness.layerWithRegistry(
    { name: "github-run-watch" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: Sqlite.layerMemory, runEffectWorker: false },
  ),
);
it("normalizes pasted URLs and rejects unrelated links", () => {
  assert.equal(parseRunUrl(url.replace("org", "Org") + "/job/999?pr=3#logs")?.url, url);
  for (const value of [
    url.replace("github.com", "example.com"),
    url.replace("repo", ".."),
    url + "0x",
    url.replace("51310046789", "0"),
  ])
    assert.isNull(parseRunUrl(value));
});
it("only notifies once per approval wait and distinguishes failure from cancellation", () => {
  const entry = { url, watch: { id: "one", waitingAttempt: 1 } };
  assert.isUndefined(transition(entry, { ...run, status: "waiting" }));
  assert.deepEqual(transition(entry, { ...run, status: "in_progress" })?.next, { id: "one" });
  for (const [conclusion, outcome] of [
    ["cancelled", "cancelled"],
    ["failure", "failed"],
    ["timed_out", "failed"],
  ] as const) {
    const result = transition(entry, { ...run, conclusion });
    assert.equal(
      result && "wake" in result ? result.wake.notification.outcome : undefined,
      outcome,
    );
    assert.isNull(result?.next);
  }
});
it.layer(layer)("Actions on a thread without a PR", (it) => {
  it.effect(
    "persists across worker restart, wakes for approval and completion, and ignores late reads",
    () =>
      Effect.gen(function* () {
        const engine = yield* OrchestratorV2;
        const threadId = ThreadId.make("actions-test");
        const get = () => engine.getThreadProjection(threadId);
        let i = 0;
        const change = (action: "start" | "stop") =>
          engine.dispatch({
            type: "thread.github-run.watch",
            commandId: CommandId.make("change-" + ++i),
            threadId,
            url,
            action,
          });
        yield* engine.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create-actions"),
          threadId,
          projectId: ProjectId.make("test"),
          title: "Release",
          modelSelection: { instanceId, model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        yield* change("start");
        yield* change("start");
        assert.equal((yield* get()).thread.githubRuns?.length, 1);
        assert.equal(
          (yield* engine.getThreadShell(threadId))?.pendingBackgroundTasks?.[0]?.kind,
          "monitor",
        );
        const stale = yield* makeSweep(() =>
          change("stop").pipe(Effect.andThen(change("start")), Effect.orDie, Effect.as(run)),
        );
        yield* stale;
        assert.equal((yield* get()).messages.length, 0);
        const waiting = yield* makeSweep(() =>
          Effect.succeed({ ...run, status: "waiting", conclusion: null }),
        );
        yield* waiting;
        yield* waiting;
        assert.deepEqual(
          (yield* get()).messages.map((m) => m.notification?.outcome),
          ["updated"],
        );
        const finished = yield* makeSweep(() => Effect.succeed(run));
        yield* finished;
        yield* finished;
        const result = yield* get();
        assert.isUndefined(result.thread.githubRuns);
        assert.sameMembers(
          result.messages.map((m) => m.notification?.outcome),
          ["updated", "completed"],
        );
        assert.deepEqual(result.runs.map((r) => r.status).sort(), ["queued", "starting"]);
        yield* change("start");
        yield* engine.dispatch({
          type: "thread.stop",
          threadId,
          commandId: CommandId.make("stop-all"),
        });
        assert.isUndefined((yield* get()).thread.githubRuns);
      }),
  );
});
