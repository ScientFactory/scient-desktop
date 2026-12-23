// Limits how much a pull request may add to Scient's test suite: declared cases, and measured CI
// seconds from the run's own reports. T3's tests are never counted. docs/internals/ci.md explains
// the numbers and the exception.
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
  // Seconds of test time, all shards added up.
  seconds: 20,
};
export const LABEL = "test-growth-ok";
export const REASON = /^\s*(?:[-*]\s+)?\**Test growth:?\**:?[ \t]+(\S.{14,})$/im;

const TEST = /\.(?:test|spec|story)\.[cm]?[jt]sx?$/;
const CASE = /^\s*(?:it|test)(?:\.\w+)*\s*[(<]/gm;
const SOURCE = /\.(?:[cm]?[jt]sx?|css|py|rs|swift|kt)$/;
const TEST_SUPPORT = /(?:^|\/)(?:tests?|__tests__|testkit|testUtils|fixtures|generated)\//;

export const allowedCases = (sourceLines) =>
  Math.min(
    LIMITS.maxCases,
    Math.max(LIMITS.freeCases, Math.floor((sourceLines * LIMITS.casesPer100Lines) / 100)),
  );

/** Scient's test files with the cases each gained or lost, and the source lines added. */
export function readDiff(diff, isUpstream) {
  const files = [];
  let sourceLines = 0;
  for (const chunk of diff.split(/^(?=diff --git )/m)) {
    const name = (prefix) => new RegExp(`^${prefix} [ab]/(.+?)\\t?$`, "m").exec(chunk)?.[1];
    const target = name("\\+\\+\\+");
    const path = target ?? name("---");
    if (!path) continue;
    if (!TEST.test(path)) {
      if (target && SOURCE.test(path) && !TEST_SUPPORT.test(path))
        sourceLines += chunk.slice(chunk.indexOf("\n+++ ") + 5).match(/^\+/gm)?.length ?? 0;
      continue;
    }
    if (isUpstream(path)) continue;
    const { net } = countTestDelta(chunk);
    if (net !== 0) files.push({ path, net, deleted: !target });
  }
  return { files, sourceLines };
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
        (result.endTime - result.startTime) / 1_000,
      ];
    });
    const ratios = files
      .filter(([path]) => weights.get(path) >= 0.5)
      .map(([path, measured]) => measured / weights.get(path))
      .sort((a, b) => a - b);
    const slowdown = ratios.length ? Math.max(1, ratios[Math.floor(ratios.length / 2)]) : 1;
    for (const [path, measured] of files) seconds.set(path, measured / slowdown);
  }
  return seconds;
}

/** A changed file's seconds are shared out by case, so a file is charged for what was added. */
export function addedSeconds(files, { seconds, weights, casesNow }) {
  return files.map((file) => {
    if (file.deleted) return { ...file, seconds: -(weights.get(file.path) ?? 0) };
    const measured = seconds.get(file.path) ?? 0;
    return { ...file, seconds: (measured * file.net) / Math.max(1, file.net, casesNow(file.path)) };
  });
}

export function judge({ files, sourceLines }) {
  const sum = (key) => files.reduce((total, file) => total + (file[key] ?? 0), 0);
  const cases = sum("net");
  const seconds = sum("seconds");
  const allowed = allowedCases(sourceLines);
  const problems = [];
  if (cases > allowed)
    problems.push(
      `It adds ${cases} test cases, net. The limit for ${sourceLines} new lines of code is ${allowed}.`,
    );
  if (seconds > LIMITS.seconds)
    problems.push(
      `Its new tests take ${Math.round(seconds)} s of CI time. The limit is ${LIMITS.seconds} s.`,
    );
  return { cases, seconds, allowed, problems };
}

/** The label alone is not enough: the description must say why the tests are worth keeping. */
export function exception({ labels, body }) {
  const labelled = labels.includes(LABEL);
  const reason = REASON.exec(body ?? "")?.[1]?.trim() ?? null;
  return { accepted: labelled && reason !== null, labelled, reason };
}

export function render(files, verdict, granted) {
  const lines = [
    `Scient tests: ${verdict.cases >= 0 ? "+" : ""}${verdict.cases} cases (limit ${verdict.allowed}), ` +
      `${verdict.seconds >= 0 ? "+" : ""}${verdict.seconds.toFixed(1)} s (limit ${LIMITS.seconds} s).`,
  ];
  if (verdict.problems.length === 0) return lines.join("\n");
  const top = (key, unit) =>
    files
      .filter((file) => file[key] > 0)
      .sort((a, b) => b[key] - a[key])
      .slice(0, 8)
      .map((file) => `- \`${file.path}\`: +${unit(file[key])}`);
  lines.push("", ...verdict.problems, "", "Most cases:", ...top("net", String));
  lines.push("", "Most time:", ...top("seconds", (value) => `${value.toFixed(1)} s`), "");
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
      attempt: Number(attempt),
      report: JSON.parse(NodeFS.readFileSync(path, "utf8")),
    });
  }
  return [...latest.values()];
}

/** Reads the change from `base` to `head` and the reports, and returns the verdict and its text. */
export function check({ base, head, reports, pull }) {
  const show = (ref, path) => git("show", `${ref}:${path}`);
  const { integrationBase } = JSON.parse(show(head, "upstream-state.json"));
  const upstream = new Set(
    git("ls-tree", "-r", "--name-only", "-z", integrationBase).split("\0").filter(Boolean),
  );
  const diff = git("diff", "-U0", "-M", "--no-ext-diff", base, head, "--", ":!.repos");
  const change = readDiff(diff, (path) => upstream.has(path));
  const weights = new Map(
    ["web", "server"].flatMap((suite) =>
      Object.entries(JSON.parse(show(base, `apps/${suite}/src/testUtils/shardWeights.json`))).map(
        ([path, value]) => [`apps/${suite}/${path}`, value],
      ),
    ),
  );
  const files = addedSeconds(change.files, {
    seconds: measuredSeconds(reports, weights),
    weights,
    casesNow: (path) => show(head, path).match(CASE)?.length ?? 0,
  });
  const verdict = judge({ files, sourceLines: change.sourceLines });
  const granted = exception(pull);
  return {
    ok: verdict.problems.length === 0 || granted.accepted,
    text: render(files, verdict, granted),
    verdict,
  };
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  const { GITHUB_REPOSITORY, PR_NUMBER, REPORTS, GITHUB_STEP_SUMMARY } = process.env;
  // Read live: the event still holds the labels and text from before an exception was granted.
  const pull = JSON.parse(
    NodeChildProcess.execFileSync("gh", ["api", `repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}`], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }),
  );
  const { ok, text } = check({
    // The checkout is the pull request merged into main; its first parent is that main.
    base: "HEAD^1",
    head: "HEAD",
    reports: readReports(REPORTS),
    pull: { labels: pull.labels.map(({ name }) => name), body: pull.body },
  });
  console.log(text);
  if (GITHUB_STEP_SUMMARY)
    NodeFS.appendFileSync(GITHUB_STEP_SUMMARY, `## Test growth\n\n${text}\n`);
  if (!ok) {
    console.log("::error::This pull request adds more tests than its limit. See the job summary.");
    process.exitCode = 1;
  }
}
