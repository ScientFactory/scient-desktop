import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  GithubRunWatch,
  type OrchestrationV2Notification,
} from "@t3tools/contracts/orchestrationV2";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import type { SourceControlDriverInstance } from "@t3tools/source-control-core/server/driver";
import * as Cause from "effect/Cause";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { forkParked } from "../serverActivation.ts";
import { SourceControlDrivers } from "../sourceControl/builtInDrivers.ts";
import { parseRunUrl } from "./githubRunUrl.ts";
import { OrchestratorV2 } from "./Orchestrator.ts";
import { PULL_REQUEST_WATCH_CANDIDATE_CONDITION } from "./pullRequestWatch.ts";

type Reader = NonNullable<SourceControlDriverInstance["workflowRun"]>;
type Result = Effect.Success<ReturnType<Reader>>;
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(GithubRunWatch)));

export function transition(entry: GithubRunWatch, run: Result | null, now: string) {
  const { url, watch } = entry;
  const notify = (
    summary: string,
    outcome: OrchestrationV2Notification["outcome"],
    next: GithubRunWatch["watch"] | null,
  ) => ({
    expected: watch,
    next,
    wake: {
      text: `${summary} (${url}). ${next ? "Scient is still watching. Check the deployment requirements before taking action." : "Scient stopped watching this run."}`,
      notification: { source: { kind: "monitor" as const, githubRunUrl: url }, outcome, summary },
    },
  });
  if (!run)
    return notify(
      "Scient could not read this GitHub Actions run. Check access to the repository and Actions",
      "unknown",
      null,
    );
  const label = `GitHub Actions run ${url.split("/").at(-1)} on ${run.headSha.slice(0, 10)} (attempt ${run.attempt})`;
  if (run.status === "completed" && run.conclusion !== "action_required") {
    const conclusion = run.conclusion ?? "unknown";
    const outcome =
      conclusion === "success"
        ? "completed"
        : conclusion === "cancelled"
          ? "cancelled"
          : ["failure", "timed_out", "startup_failure"].includes(conclusion)
            ? "failed"
            : "unknown";
    return notify(`${label} finished with conclusion ${conclusion}`, outcome, null);
  }
  if (run.status === "waiting" || run.conclusion === "action_required") {
    if (watch.waiting?.attempt === run.attempt) return;
    return notify(`${label} is waiting. Check for a pending approval`, "updated", {
      ...watch,
      waiting: { attempt: run.attempt, since: now },
    });
  }
  if (watch.waiting) return { expected: watch, next: { id: watch.id, startedAt: watch.startedAt } };
}

/** A single GitHub request per run across all watching threads. No agent turn during quiet reads. */
export const makeSweep = Effect.fn("GithubRunWatch.makeSweep")(function* (read: Reader) {
  const engine = yield* OrchestratorV2;
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const failures = new Map<string, number>();
  return Effect.gen(function* () {
    // Each entry has a "watch" key, so the existing partial index covers this query too.
    const rows = yield* sql<{ thread_id: string; runs: string }>`
      SELECT thread_id, json_extract(payload_json,'$.githubRuns') AS runs
      FROM orchestration_v2_projection_threads INDEXED BY orchestration_v2_projection_threads_pull_request_watch_idx
      WHERE ${sql.literal(PULL_REQUEST_WATCH_CANDIDATE_CONDITION)}
        AND json_valid(payload_json) AND json_type(payload_json,'$.githubRuns[0]') IS NOT NULL
        AND json_extract(payload_json,'$.handoff.state') IS NOT 'departed'
    `;
    const groups = new Map<string, Array<{ threadId: ThreadId; entry: GithubRunWatch }>>();
    const live = new Set<string>();
    for (const row of rows) {
      for (const entry of yield* decode(row.runs)) {
        live.add(entry.watch.id);
        const group = groups.get(entry.url) ?? [];
        group.push({ threadId: ThreadId.make(row.thread_id), entry });
        groups.set(entry.url, group);
      }
    }
    for (const key of failures.keys()) if (!live.has(key)) failures.delete(key);
    yield* Effect.forEach(
      groups,
      ([url, group]) =>
        Effect.gen(function* () {
          const target = parseRunUrl(url);
          if (!target) return;
          const result = yield* read(target.repository, target.runId).pipe(
            Effect.match({
              onFailure: (failure) => failure,
              onSuccess: (run) => run,
            }),
          );
          // A transport outage can outlast the build. Only repeated access or invalid
          // response errors end a registration, and a new watcher gets its own retries.
          if (result === "limited" || result === "retry") return;
          const now = DateTime.formatIso(yield* DateTime.now);
          for (const { threadId, entry } of group) {
            const key = entry.watch.id;
            if (result === "unavailable") {
              const count = (failures.get(key) ?? 0) + 1;
              failures.set(key, count);
              if (count < 8) continue;
            } else failures.delete(key);
            const action = transition(entry, result === "unavailable" ? null : result, now);
            if (!action) continue;
            const uuid = yield* random.uuidV4();
            yield* engine
              .dispatch({
                type: "thread.github-run.watch",
                commandId: CommandId.make(`server:actions:${uuid}`),
                threadId,
                url,
                action,
              })
              .pipe(
                Effect.catch(() =>
                  Effect.logWarning("Could not record GitHub Actions watch update", { threadId }),
                ),
              );
          }
        }),
      { concurrency: 4, discard: true },
    );
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const drivers = yield* SourceControlDrivers;
    const sweep = yield* makeSweep((repository, id) =>
      Effect.gen(function* () {
        const driver = yield* drivers.get(SourceControlProviderKind.make("github"));
        if (!driver?.workflowRun) return yield* Effect.fail("unavailable" as const);
        return yield* driver.workflowRun(repository, id);
      }),
    );
    yield* forkParked(
      sweep.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("GitHub Actions watch sweep failed"),
        ),
        Effect.repeat(Schedule.spaced("30 seconds")),
      ),
    );
  }),
);
