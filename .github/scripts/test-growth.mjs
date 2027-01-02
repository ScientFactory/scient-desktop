// Limits how much a pull request may add to Scient's test suite: declared cases, and measured CI
// seconds from the run's own reports. T3's tests are never counted. docs/internals/ci.md explains
// the numbers and the exception. Cases need only Git, so a job of their own fails at once; time
// needs the shards' reports.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const { countTestDelta } = NodeModule.createRequire(import.meta.url)("./test-delta.cjs");

export const LIMITS = {
  // Any pull request may add this many cases; a larger change earns more with the code it adds.
  freeCases: 25,
  casesPer100Lines: 1.5,
  maxCases: 100,
  // Seconds of test time, all shards added up: about 1% of what the web and server suites take.
  seconds: 40,
  // One unchanged file can take 2.5 times as long in the next run, so an existing file is charged
  // only past that.
  noise: 2.5,
};
export const LABEL = "test-growth-ok";
export const REASON = /^\s*(?:[-*]\s+)?\**Test growth:?\**:?[ \t]+([^\s<].{14,}?)\s*$/im;

/** A shard this much slower than its suite, against the recorded weights, has stale ones. */
export const DRIFT = 1.3;
export const PARTS = ["cases", "time"];

const TEST = /\.(?:test|spec|story)\.[cm]?[jt]sx?$/;
const SOURCE = /\.(?:[cm]?[jt]sx?|css|py|rs|swift|kt)$/;
const TEST_SUPPORT = /(?:^|\/)(?:tests?|__tests__|testkit|testUtils|fixtures|generated)\//;

export const allowedCases = (sourceLines) =>
  Math.min(
    LIMITS.maxCases,
    Math.max(LIMITS.freeCases, Math.floor((sourceLines * LIMITS.casesPer100Lines) / 100)),
  );

const pathsOf = (chunk) => {
  const name = (prefix) => new RegExp(`^${prefix} [ab]/(.+?)\\t?$`, "m").exec(chunk)?.[1];
  return { source: name("---"), target: name("\\+\\+\\+") };
};
const chunksOf = (diff) => diff.split(/^(?=diff --git )/m).filter(Boolean);

/**
 * Scient's changed test files with the cases each gained or lost. T3's files are the ones in its
 * tree: the old tree for a file the change deletes, the new one for a file it leaves.
 */
export function changedTests(diff, { upstreamBefore, upstreamAfter }) {
  return chunksOf(diff).flatMap((chunk) => {
    const { source, target } = pathsOf(chunk);
    const path = target ?? source;
    if (!path || !TEST.test(path)) return [];
    if (target ? upstreamAfter.has(path) : upstreamBefore.has(path)) return [];
    return [{ path, net: countTestDelta(chunk).net, added: !source, deleted: !target }];
  });
}

export const addedSourceLines = (diff) =>
  chunksOf(diff).reduce((total, chunk) => {
    const { target } = pathsOf(chunk);
    if (!target || !SOURCE.test(target) || TEST.test(target) || TEST_SUPPORT.test(target))
      return total;
    return total + (chunk.slice(chunk.indexOf("\n+++ ") + 5).match(/^\+/gm)?.length ?? 0);
  }, 0);

/**
 * Each shard whose files took at least DRIFT times their recorded weights, compared with the whole
 * suite and after allowing for the runner's speed: heavy files grew, or new ones have no weight.
 */
export function shardDrift(reports, weights) {
  const shards = reports.map(({ suite, shard, report }) => {
    const files = [...measuredSeconds([{ suite, report }], weights)];
    const sum = (values) => values.reduce((total, value) => total + value, 0);
    return {
      suite,
      shard,
      measured: sum(files.map(([, seconds]) => seconds)),
      recorded: sum(files.map(([path]) => weights.get(path) ?? 0)),
    };
  });
  return shards.flatMap(({ suite, shard, measured, recorded }) => {
    const all = (key) =>
      shards.reduce((total, other) => total + (other.suite === suite ? other[key] : 0), 0);
    const ratio = measured / recorded / (all("measured") / all("recorded"));
    return ratio >= DRIFT ? [{ suite, shard, ratio }] : [];
  });
}

/** A file whose tests were all skipped may have no times. Any other file without them is unknown. */
function secondsOf({ startTime, endTime, assertionResults = [] }) {
  if (Number.isFinite(startTime) && Number.isFinite(endTime) && endTime >= startTime)
    return (endTime - startTime) / 1_000;
  const skipped = ({ status }) => ["pending", "skipped", "todo", "disabled"].includes(status);
  return assertionResults.length > 0 && assertionResults.every(skipped) ? 0 : undefined;
}

/**
 * Each test file's seconds from the run's reports. A slow runner makes every file in its shard
 * slow, so a shard slower than the recorded weights is scaled back to them.
 */
export function measuredSeconds(reports, weights) {
  const seconds = new Map();
  for (const { suite, report } of reports) {
    const files = report.testResults.map((result) => {
      const marker = `/apps/${suite}/`;
      const name = result.name.replaceAll("\\", "/");
      return [
        `apps/${suite}/${name.slice(name.lastIndexOf(marker) + marker.length)}`,
        secondsOf(result),
      ];
    });
    const ratios = files
      .filter(([path, measured]) => weights.get(path) >= 0.5 && measured !== undefined)
      .map(([path, measured]) => measured / weights.get(path))
      .sort((a, b) => a - b);
    const slowdown = ratios.length ? Math.max(1, ratios[Math.floor(ratios.length / 2)]) : 1;
    for (const [path, measured] of files)
      if (measured !== undefined) seconds.set(path, measured / slowdown);
  }
  return seconds;
}

/**
 * Seconds each file adds. An existing file, even if moved (`renames`: new path to old), counts only
 * past the noise, and gives back what it shrank by when it lost cases, so splitting a file is free.
 * `untimed` files should have been reported; `unrecorded` ones have no recorded time to compare.
 */
export function timeFiles(files, { seconds, weights, ran, renames = new Map() }) {
  const untimed = [];
  const unrecorded = [];
  const deleted = new Set(files.filter((file) => file.deleted).map((file) => file.path));
  // A test moved from a T3 file is not in `deleted`, so it stays a new file.
  const movedFrom = (file) => {
    const old = file.added ? renames.get(file.path) : undefined;
    return deleted.has(old) ? old : undefined;
  };
  const moved = new Set(files.map(movedFrom).filter(Boolean));
  const timed = files.map((file) => {
    const suite = /^apps\/(web|server)\//.exec(file.path)?.[1];
    if (file.deleted)
      return { ...file, seconds: moved.has(file.path) ? 0 : -(weights.get(file.path) ?? 0) };
    const measured = seconds.get(file.path);
    if (measured === undefined) {
      if (suite && ran[suite]) untimed.push(file.path);
      return { ...file, seconds: 0 };
    }
    const old = movedFrom(file);
    if (file.added && !old) return { ...file, seconds: measured };
    const recorded = weights.get(old ?? file.path);
    if (recorded === undefined) {
      unrecorded.push(file.path);
      return { ...file, seconds: 0 };
    }
    const net = file.net + (files.find(({ path }) => path === old)?.net ?? 0);
    const counts = measured > recorded * LIMITS.noise || (net < 0 && measured < recorded);
    return { ...file, seconds: counts ? measured - recorded : 0 };
  });
  return { files: timed, untimed, unrecorded };
}

export function judge({ files, sourceLines, untimed = [], parts = PARTS }) {
  const sum = (key) => files.reduce((total, file) => total + (file[key] ?? 0), 0);
  const cases = sum("net");
  const seconds = sum("seconds");
  const allowed = allowedCases(sourceLines);
  const problems = [];
  if (parts.includes("cases") && cases > allowed)
    problems.push(
      `It adds ${cases} test cases, net. The limit for ${sourceLines} new lines of code is ${allowed}.`,
    );
  if (parts.includes("time") && seconds > LIMITS.seconds)
    problems.push(
      `Its tests add ${Math.round(seconds)} s of CI time. The limit is ${LIMITS.seconds} s. ` +
        "If one existing file was only slow this once, rerun its shard.",
    );
  return { cases, seconds, allowed, problems, untimed, parts };
}

/** The label alone is not enough: the description must say why the tests are worth keeping. */
export function exception({ labels, body }) {
  const labelled = labels.includes(LABEL);
  const reason = REASON.exec(body ?? "")?.[1]?.trim() ?? null;
  return { accepted: labelled && reason !== null, labelled, reason };
}

export function render({ files, unrecorded = [] }, verdict, granted) {
  const timed = verdict.parts.includes("time");
  const lines = [
    "Scient tests: " +
      [
        verdict.parts.includes("cases") &&
          `${verdict.cases >= 0 ? "+" : ""}${verdict.cases} cases (limit ${verdict.allowed})`,
        timed &&
          `${verdict.seconds >= 0 ? "+" : ""}${verdict.seconds.toFixed(1)} s (limit ${LIMITS.seconds} s)`,
      ]
        .filter(Boolean)
        .join(", ") +
      ".",
  ];
  if (unrecorded.length > 0)
    lines.push(
      "",
      `Not timed, no recorded time yet: ${unrecorded.map((p) => `\`${p}\``).join(", ")}.`,
    );
  if (verdict.untimed.length > 0)
    lines.push(
      "",
      "These changed tests have no timing in this run's reports, so their time is unknown:",
      ...verdict.untimed.map((path) => `- \`${path}\``),
      "Fix a failed test shard first; if none failed, rerun this job.",
    );
  if (verdict.problems.length === 0) return lines.join("\n");
  const top = (key, unit) =>
    files
      .filter((file) => file[key] > 0)
      .sort((a, b) => b[key] - a[key])
      .slice(0, 8)
      .map((file) => `- \`${file.path}\`: +${unit(file[key])}`);
  lines.push("", ...verdict.problems);
  if (verdict.parts.includes("cases")) lines.push("", "Most cases:", ...top("net", String));
  if (timed) lines.push("", "Most time:", ...top("seconds", (value) => `${value.toFixed(1)} s`));
  lines.push("");
  if (granted.accepted) lines.push(`Accepted by \`${LABEL}\`: ${granted.reason}`);
  else
    lines.push(
      "Drop cases another test already covers or that miss the keep bar in docs/internals/15_testing.md, " +
        "fold repeated cases into one table, and move logic out of browser tests. Removing old tests counts too.",
      "",
      "If every added test is worth keeping, ask for an exception: a line `Test growth: <why these tests>` " +
        `in the description and the \`${LABEL}\` label. Then rerun the failed jobs; the tests do not run again.` +
        (granted.labelled ? ` The label is there; the \`Test growth:\` line is missing.` : ""),
    );
  return lines.join("\n");
}

const git = (...args) =>
  NodeChildProcess.execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });

function readReports(directory) {
  const latest = new Map();
  if (!directory || !NodeFS.existsSync(directory)) return [];
  for (const entry of NodeFS.readdirSync(directory)) {
    const match = /^vitest-(web|server)-(\d+)-attempt-(\d+)$/.exec(entry);
    if (!match) continue;
    const [, suite, shard, attempt] = match;
    const kept = latest.get(`${suite}-${shard}`);
    if (kept && kept.attempt > Number(attempt)) continue;
    const path = NodePath.join(directory, entry, `vitest-${suite}-${shard}.json`);
    if (!NodeFS.existsSync(path)) continue;
    latest.set(`${suite}-${shard}`, {
      suite,
      shard: Number(shard),
      attempt: Number(attempt),
      report: JSON.parse(NodeFS.readFileSync(path, "utf8")),
    });
  }
  return [...latest.values()];
}

/**
 * Reads the change from `base` to `head`, and for `time` the reports, and returns the verdict on
 * `parts` and its text.
 */
export function check({ base, head, reports = [], ran = {}, pull, parts = PARTS }) {
  const show = (ref, path) => git("show", `${ref}:${path}`);
  const upstream = (ref) => {
    const { integrationBase } = JSON.parse(show(ref, "upstream-state.json"));
    const listed = git("ls-tree", "-r", "--name-only", "-z", integrationBase);
    return new Set(listed.split("\0").filter(Boolean));
  };
  // Tests without rename detection, so a T3 test moved to a Scient name counts as Scient's; a
  // Scient test that only moves is a removal and an addition that cancel out.
  const diff = (options, ...paths) =>
    git("diff", ...options, "--no-ext-diff", base, head, "--", ...paths);
  const tests = ["*.test.*", "*.spec.*", "*.story.*"];
  const changed = changedTests(diff(["-U0", "--no-renames"], ...tests), {
    upstreamBefore: upstream(base),
    upstreamAfter: upstream(head),
  });
  const weights = new Map(
    ["web", "server"].flatMap((suite) =>
      Object.entries(JSON.parse(show(base, `apps/${suite}/src/testUtils/shardWeights.json`))).map(
        ([path, value]) => [`apps/${suite}/${path}`, value],
      ),
    ),
  );
  const moves = diff(["--name-status", "-z", "-M", "--diff-filter=R"], ...tests);
  const renames = new Map(
    [...moves.matchAll(/R\d+\0([^\0]+)\0([^\0]+)\0/g)].map(([, old, path]) => [path, old]),
  );
  const seconds = measuredSeconds(reports, weights);
  const timing = timeFiles(changed, { seconds, weights, ran, renames });
  const verdict = judge({
    files: timing.files,
    sourceLines: addedSourceLines(diff(["-U0", "-M"], ":!.repos")),
    untimed: timing.untimed,
    parts,
  });
  const granted = exception(pull);
  return {
    // An exception covers known growth, not time nobody measured.
    ok: verdict.untimed.length === 0 && (verdict.problems.length === 0 || granted.accepted),
    text: render(timing, verdict, granted),
    verdict,
    drift: shardDrift(reports, weights),
  };
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  const [part] = process.argv.slice(2);
  if (!PARTS.includes(part)) throw new Error("Usage: node test-growth.mjs cases|time");
  const { GITHUB_REPOSITORY, PR_NUMBER, REPORTS, WEB, SERVER, GITHUB_STEP_SUMMARY } = process.env;
  // Read live: the event still holds the labels and text from before an exception was granted.
  const pull = JSON.parse(
    NodeChildProcess.execFileSync("gh", ["api", `repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}`], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }),
  );
  const { ok, text, drift } = check({
    // The checkout is the pull request merged into main; its first parent is that main.
    base: "HEAD^1",
    head: "HEAD",
    // Without reports nothing was expected to time a file.
    ...(part === "time" && {
      reports: readReports(REPORTS),
      // Only a release-notes change skips a suite.
      ran: { web: WEB !== "skipped", server: SERVER !== "skipped" },
    }),
    parts: [part],
    pull: { labels: pull.labels.map(({ name }) => name), body: pull.body },
  });
  console.log(text);
  if (GITHUB_STEP_SUMMARY)
    NodeFS.appendFileSync(GITHUB_STEP_SUMMARY, `## Test growth: ${part}\n\n${text}\n`);
  // Never fails the job: the split is only slower, and this change may not be the cause.
  if (drift.length > 0)
    console.log(
      "::warning title=Shard weights are out of date::" +
        drift
          .map(({ suite, shard, ratio }) => `${suite} shard ${shard} took ${ratio.toFixed(2)}x`)
          .join(", ") +
        " what its recorded weights predict. Refresh them with .github/scripts/ci-shard-weights.mjs; " +
        "docs/internals/ci.md#shard-weights has the commands.",
    );
  if (!ok) {
    console.log(
      "::error::This pull request adds more tests than its limit, or tests that were not timed. See the job summary.",
    );
    process.exitCode = 1;
  }
}
