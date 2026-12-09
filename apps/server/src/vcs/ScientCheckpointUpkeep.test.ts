import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";

import * as ProcessRunner from "../processRunner.ts";
import * as Upkeep from "./ScientCheckpointUpkeep.ts";

interface Run {
  readonly gitCommonDir: string;
  readonly args: ReadonlyArray<string>;
}

const gitDirOf = (args: ReadonlyArray<string>) => args[args.indexOf("--git-dir") + 1]!;

const succeeded = (): ProcessRunner.ProcessRunOutput => ({
  stdout: "",
  stderr: "",
  code: ChildProcessSpawner.ExitCode(0),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

// `runs` records maintenance runs; the policy read before each answers with `config`.
const makeUpkeep = Effect.fn(function* (
  run: (input: ProcessRunner.ProcessRunInput) => Effect.Effect<ProcessRunner.ProcessRunOutput>,
  config: (gitCommonDir: string, key: string) => string = () => "",
) {
  const runs: Array<Run> = [];
  const scope = yield* Scope.make();
  const upkeep = yield* Upkeep.make.pipe(
    Effect.provideService(
      ProcessRunner.ProcessRunner,
      ProcessRunner.ProcessRunner.of({
        run: (input) => {
          const gitCommonDir = gitDirOf(input.args);
          if (input.args.includes("config")) {
            const stdout = config(gitCommonDir, input.args.at(-1)!);
            return Effect.succeed({
              ...succeeded(),
              code: ChildProcessSpawner.ExitCode(stdout === "" ? 1 : 0),
              stdout,
            });
          }
          return Effect.sync(() => runs.push({ gitCommonDir, args: input.args })).pipe(
            Effect.andThen(run(input)),
          );
        },
      }),
    ),
    Scope.provide(scope),
  );
  return { upkeep, runs, scope };
});

const advance = (duration: Duration.Input) => TestClock.adjust(duration);

it.effect("runs Git's own automatic gc maintenance once after a burst of checkpoints", () =>
  Effect.gen(function* () {
    const { upkeep, runs } = yield* makeUpkeep(() => Effect.succeed(succeeded()));
    for (let turn = 0; turn < 5; turn++) {
      yield* upkeep.request("/repo/.git");
      yield* advance("40 seconds");
    }
    assert.strictEqual(runs.length, 0, "no upkeep while checkpoints keep arriving");
    yield* advance(Duration.sum(Upkeep.UPKEEP_QUIET_PERIOD, Upkeep.UPKEEP_TICK));
    const policy = { disabled: false, prunesTooSoon: false };
    assert.deepStrictEqual(runs, [
      { gitCommonDir: "/repo/.git", args: Upkeep.upkeepGitArgs("/repo/.git", policy) },
    ]);
    // Foreground, under Git's maintenance lock: never a detached repack, never a bare gc.
    assert.includeMembers(
      [...runs[0]!.args],
      ["maintenance.autoDetach=false", "maintenance", "run", "--auto", "--task=gc"],
    );
  }),
);

it.effect("leaves a repository with automatic maintenance turned off alone", () =>
  Effect.gen(function* () {
    const { upkeep, runs } = yield* makeUpkeep(
      () => Effect.succeed(succeeded()),
      (gitCommonDir, key) =>
        gitCommonDir === "/off/.git" && key === "maintenance.auto" ? "false\n" : "",
    );
    yield* upkeep.request("/off/.git");
    yield* upkeep.request("/on/.git");
    yield* advance(Duration.sum(Upkeep.UPKEEP_QUIET_PERIOD, Upkeep.UPKEEP_TICK));
    assert.deepStrictEqual(
      runs.map((run) => run.gitCommonDir),
      ["/on/.git"],
    );
  }),
);

it.effect("never prunes objects younger than two weeks, whatever gc.pruneExpire says", () =>
  Effect.gen(function* () {
    const { upkeep, runs } = yield* makeUpkeep(
      () => Effect.succeed(succeeded()),
      // `1.second.ago` as Git reports it: a cutoff one second before now (test clock: 0).
      (_, key) => (key === "gc.pruneExpire" ? "-1\n" : ""),
    );
    yield* upkeep.request("/repo/.git");
    yield* advance(Duration.sum(Upkeep.UPKEEP_QUIET_PERIOD, Upkeep.UPKEEP_TICK));
    assert.includeMembers([...runs[0]!.args], ["gc.pruneExpire=2.weeks.ago"]);
  }),
);

it("reads the repository's maintenance policy", () => {
  const nowSeconds = 1_800_000_000;
  const policy = (maintenanceAuto: string, pruneExpire: string) =>
    Upkeep.parseUpkeepPolicy({ maintenanceAuto, pruneExpire, nowSeconds });
  assert.deepStrictEqual(policy("", ""), { disabled: false, prunesTooSoon: false });
  assert.deepStrictEqual(policy("false\n", ""), { disabled: true, prunesTooSoon: false });
  // now, one second ago, a day ago: too soon. Two weeks or longer, and never (0): kept.
  for (const cutoff of ["18446744073709551615", `${nowSeconds - 1}`, `${nowSeconds - 86_400}`]) {
    assert.isTrue(policy("", cutoff).prunesTooSoon, cutoff);
  }
  for (const cutoff of [`${nowSeconds - 14 * 86_400}`, `${nowSeconds - 30 * 86_400}`, "0"]) {
    assert.isFalse(policy("", cutoff).prunesTooSoon, cutoff);
  }
});

it.effect("stops a running upkeep when the server stops", () =>
  Effect.gen(function* () {
    const interrupted = yield* Deferred.make<void>();
    const { upkeep, runs, scope } = yield* makeUpkeep(() =>
      Effect.never.pipe(Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined))),
    );
    yield* upkeep.request("/repo/.git");
    yield* advance(Duration.sum(Upkeep.UPKEEP_QUIET_PERIOD, Upkeep.UPKEEP_TICK));
    assert.strictEqual(runs.length, 1);
    yield* Scope.close(scope, Exit.void);
    assert.isTrue(yield* Deferred.isDone(interrupted));
  }),
);
