// oxlint-disable effecttsgo/node-builtin-import -- vitest loads this sequencer from the config,
// outside any Effect runtime, and only needs path.relative.
import * as NodePath from "node:path";

import { BaseSequencer, type TestSpecification } from "vite-plus/test/node";

// SCIENT-FORK: see estimatedSeconds.
import { declaredCases } from "../../../../packages/shared/src/testing/declaredCases.ts";
import pureUnitFiles from "./pureUnitFiles.json" with { type: "json" };
import shardWeights from "./shardWeights.json" with { type: "json" };
import skippedOnLinux from "./skippedOnLinux.json" with { type: "json" };

// SCIENT-FORK:START — a file without a recorded time is estimated from the cases it declares: the
// suite's seconds per declared case, January 2027. T3 counts every such file as 0.6 s.
const estimatedSeconds = (key: string, file: string) =>
  declaredCases(file) * (sharedFiles.has(key) ? 0.03 : 0.5);
// SCIENT-FORK:END
// Measured on CI shards: what a file costs before its first test, beyond its recorded time.
const FILE_START_SECONDS = 2.2;
// SCIENT-FORK:START — a file that shares a process finds its modules loaded.
const SHARED_FILE_START_SECONDS = 0.1;
// The last shard also runs the performance checks: about 44 s, in which it would run
// this many seconds of files.
const LAST_SHARD_OTHER_WORK_SECONDS = 145;
const sharedFiles = new Set<string>([...pureUnitFiles, ...skippedOnLinux]);
// SCIENT-FORK:END

const recordedSeconds: Readonly<Record<string, number>> = shardWeights;

// Count each file's start cost; derive identical splits so each file runs once.
export class WeightedShardSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard ?? { index: 1, count: 1 };
    // SCIENT-FORK:START — a run that names some projects would leave the others' files in no shard.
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
    // SCIENT-FORK:END
    const weighted = files
      .map((spec) => {
        const key = NodePath.relative(this.ctx.config.root, spec.moduleId).replaceAll("\\", "/");
        const recorded = recordedSeconds[key] ?? estimatedSeconds(key, spec.moduleId);
        const start = sharedFiles.has(key) ? SHARED_FILE_START_SECONDS : FILE_START_SECONDS;
        return { spec, key, seconds: recorded + start };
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
