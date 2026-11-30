// @effect-diagnostics nodeBuiltinImport:off -- The pass reads and writes real watch files.
import * as NodeFSP from "node:fs/promises";

import { readLiteratureWatch } from "@scientfactory/scient-sources/literature-watch-store";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  literatureWatchTaskId,
  restoreLiteratureWatchSchedules,
} from "./LiteratureWatchSchedule.ts";
import {
  literatureWatchFixture,
  literatureWatchTaskForTest,
  scheduledTasksForTest,
} from "./LiteratureWatchSchedule.testkit.ts";

const roots: Array<string> = [];
afterEach(() => Promise.all(roots.splice(0).map((root) => NodeFSP.rm(root, { recursive: true }))));

describe("literature watch schedule pass", () => {
  it.effect("puts a task back on the watch's cadence and keeps it switched off", () =>
    Effect.gen(function* () {
      const { library, watchId } = yield* Effect.promise(() => literatureWatchFixture(roots));
      const scheduler = scheduledTasksForTest([
        literatureWatchTaskForTest(watchId, { enabled: false, everyDays: 1 }),
      ]);
      yield* restoreLiteratureWatchSchedules(library).pipe(Effect.provide(scheduler.layer));
      expect(scheduler.tasks.get(literatureWatchTaskId(watchId))).toMatchObject({
        enabled: false,
        schedule: { type: "interval", everyMs: 7 * 24 * 60 * 60 * 1000 },
      });
      expect((yield* Effect.promise(() => readLiteratureWatch(library, watchId))).paused).toBe(
        true,
      );
    }),
  );
});
