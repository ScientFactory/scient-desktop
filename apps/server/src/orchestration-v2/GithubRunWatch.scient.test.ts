import { assert, it } from "@effect/vitest";
import { CommandId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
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
  const now = "2026-12-23T10:00:00.000Z";
  const watch = { id: "one", startedAt: now };
  const entry = { url, watch: { ...watch, waiting: { attempt: 1, since: now } } };
  assert.deepEqual(
    transition({ url, watch }, { ...run, conclusion: "action_required" }, now)?.next,
    entry.watch,
  );
  assert.isUndefined(transition(entry, { ...run, status: "waiting" }, now));
  assert.deepEqual(transition(entry, { ...run, status: "in_progress" }, now)?.next, watch);
  for (const [conclusion, outcome] of [
    ["cancelled", "cancelled"],
    ["failure", "failed"],
    ["timed_out", "failed"],
  ] as const) {
    const result = transition(entry, { ...run, conclusion }, now);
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
        const change = (action: "start" | "stop", target = url) =>
          engine.dispatch({
            type: "thread.github-run.watch",
            commandId: CommandId.make("change-" + ++i),
            threadId,
            url: target,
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
        const other = url + "7";
        yield* change("start", other);
        const offline = yield* makeSweep(() => Effect.fail("retry" as const));
        for (let j = 0; j < 10; j++) yield* offline;
        const refused = yield* makeSweep(() => Effect.fail("unavailable" as const));
        yield* refused;
        assert.lengthOf((yield* get()).thread.githubRuns ?? [], 2);
        yield* change("stop", other);
        assert.isEmpty((yield* get()).messages);
        const waiting = yield* makeSweep(() =>
          Effect.succeed({ ...run, status: "waiting", conclusion: null }),
        );
        yield* waiting;
        yield* waiting;
        assert.deepEqual(
          (yield* get()).messages.map((m) => m.notification?.outcome),
          ["updated"],
        );
        assert.isString((yield* get()).thread.githubRuns?.[0]?.watch.waiting?.since);
        // The first notice is still starting. A second run's approval queues behind it.
        yield* change("start", other);
        yield* waiting;
        const queued = Effect.gen(function* () {
          return (yield* get()).runs.filter((r) => r.status === "queued");
        });
        assert.lengthOf(yield* queued, 1);
        yield* change("stop", other);
        assert.isEmpty(yield* queued);
        yield* change("start", other);
        yield* waiting;
        const finishOther = yield* makeSweep((_, id) =>
          Effect.succeed(
            id === Number(other.split("/").at(-1))
              ? run
              : { ...run, status: "waiting", conclusion: null },
          ),
        );
        yield* finishOther;
        const [last] = yield* queued;
        assert.equal(
          (yield* get()).messages.find((m) => m.id === last?.userMessageId)?.notification?.outcome,
          "completed",
        );
        assert.lengthOf(yield* queued, 1);
        yield* change("stop", other);
        assert.isEmpty(yield* queued);
        const finished = yield* makeSweep(() => Effect.succeed(run));
        yield* finished;
        yield* finished;
        const result = yield* get();
        assert.isUndefined(result.thread.githubRuns);
        const [completion] = yield* queued;
        assert.lengthOf(yield* queued, 1);
        assert.equal(
          result.messages.find((m) => m.id === completion?.userMessageId)?.notification?.outcome,
          "completed",
        );
        yield* change("start", other);
        yield* engine.dispatch({
          type: "thread.stop",
          threadId,
          commandId: CommandId.make("stop-all"),
        });
        assert.isUndefined((yield* get()).thread.githubRuns);
        assert.isEmpty(yield* queued);
      }),
  );
});
