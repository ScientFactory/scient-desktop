// SCIENT-FORK:START — read by the web and server shard sequencers.
// oxlint-disable effecttsgo/node-builtin-import -- Vitest loads this outside the app runtime.
import * as NodeFS from "node:fs";

const CASE = /^\s*(?:it|test)(?:\.(?!skip\b|todo\b)\w+)*\s*[(<`]/gmu;

/** How many cases a test file declares, at least one: every shard reads the same number. */
export const declaredCases = (file: string) =>
  Math.max(1, NodeFS.readFileSync(file, "utf8").match(CASE)?.length ?? 0);
// SCIENT-FORK:END
