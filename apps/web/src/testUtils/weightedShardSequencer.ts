// oxlint-disable effecttsgo/node-builtin-import -- Vitest loads this outside the app runtime.
import * as NodePath from "node:path";

import { BaseSequencer, type TestSpecification } from "vite-plus/test/node";

import { declaredCases } from "../../../../packages/shared/src/testing/declaredCases";
import pureUnitFiles from "./pureUnitFiles.json" with { type: "json" };
import shardWeights from "./shardWeights.json" with { type: "json" };

const recordedSeconds: Readonly<Record<string, number>> = shardWeights;
// A file without a recorded time is estimated from the cases it declares: the suite's seconds per
// declared case, January 2027.
const SECONDS_PER_BROWSER_CASE = 0.57;
const SECONDS_PER_UNIT_CASE = 0.25;
const SECONDS_PER_SHARED_UNIT_CASE = 0.015;
// Unit files run beside the browser files and end about a minute before them, so a shard is as long
// as its browser files. Over 42 CI shards, its seconds were 47 + 0.44 x browser + 0.12 x unit.
const UNIT_SHARE = 0.25;
// A unit file loads its modules before its first test, unless its process already has them.
const UNIT_FILE_LOAD_SECONDS = 1;
// The last shard also builds the web client and runs the performance checks: about 110 s, in which
// it would run this many seconds of browser files.
const LAST_SHARD_OTHER_WORK_SECONDS = 245;
const sharedFiles = new Set<string>(pureUnitFiles);

/** What one file adds to its shard, in seconds of browser tests. */
function cost(key: string, file: string) {
  const recorded = recordedSeconds[key];
  if (/\.browser\.test\.tsx?$/u.test(key))
    return recorded ?? declaredCases(file) * SECONDS_PER_BROWSER_CASE;
  if (sharedFiles.has(key))
    return UNIT_SHARE * (recorded ?? declaredCases(file) * SECONDS_PER_SHARED_UNIT_CASE);
  return (
    UNIT_SHARE *
    (UNIT_FILE_LOAD_SECONDS + (recorded ?? declaredCases(file) * SECONDS_PER_UNIT_CASE))
  );
}

/** Longest-first allocation across the web projects. */
export class WeightedShardSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard ?? { index: 1, count: 1 };
    const keys = new Set(
      files.map((spec) =>
        NodePath.relative(this.ctx.config.root, spec.moduleId).replaceAll("\\", "/"),
      ),
    );
    const absent = pureUnitFiles.filter((file) => !keys.has(file));
    if (absent.length > 0)
      throw new Error(
        `${absent.length} files that share a process are not in this run, such as ${absent[0]}. ` +
          "A shard must split every project's files, or some run in no shard.",
      );
    const weighted = files
      .map((spec) => {
        const key = NodePath.relative(this.ctx.config.root, spec.moduleId).replaceAll("\\", "/");
        return { spec, key, seconds: cost(key, spec.moduleId) };
      })
      .toSorted((a, b) => b.seconds - a.seconds || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

    const loads = Array.from({ length: count }, () => 0);
    loads[count - 1] = LAST_SHARD_OTHER_WORK_SECONDS;
    const picked: TestSpecification[] = [];
    for (const file of weighted) {
      const least = Math.min(...loads);
      const lightest = loads.indexOf(least);
      loads[lightest] = least + file.seconds;
      if (lightest === index - 1) picked.push(file.spec);
    }
    return picked;
  }
}
