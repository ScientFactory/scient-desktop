const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { validateResult, validateScenarios } = require("./thread-transfer-report.cjs");

const WORKFLOW = ".github/workflows/ci.yml";
const { jobFailures } = require("./ci-check.cjs");
const { comparisonBase } = require("./ci-comparison-base.cjs");
// The main ruleset lands at most this many queue entries in one push (max_entries_to_merge).
const MAX_QUEUE_SEGMENTS = 6;
const SCHEMA = 4;
const RECEIPT_KEYS = [
  "schemaVersion",
  "event",
  "repository",
  "workflow",
  "workflowSha",
  "runId",
  "runAttempt",
  "headSha",
  "baseSha",
  "treeSha",
  "reusedFrom",
  "reports",
  "overleafWindows",
];
const SHA = /^[a-f0-9]{40}$/;
const MAX_REPORT = 64 * 1024 * 1024;
// The test_web and test_server matrix sizes in ci.yml.
const SHARDS = { web: 7, server: 6 };
const TRANSFER_RESULT = "thread-transfer-result.json";
const TRANSFER_SCENARIOS = "thread-transfer-scenarios.json";
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};
/** A run that has not passed its gates, as opposed to evidence that is damaged or unreadable. */
class Unqualified extends Error {}
const qualified = (condition, message) => {
  if (!condition) throw new Unqualified(message);
};
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const directory = (env) => path.join(env.RUNNER_TEMP, "ci-queue-reuse");

function identity(context, env) {
  assert(env.RUNNER_TEMP, "Runner temporary directory is missing");
  const repository = `${context.repo.owner}/${context.repo.repo}`;
  const runAttempt = Number(env.GITHUB_RUN_ATTEMPT);
  assert(SHA.test(context.sha) && context.sha === env.GITHUB_SHA, "Head identity is missing");
  assert(SHA.test(env.GITHUB_WORKFLOW_SHA), "Workflow source identity is missing");
  assert(positive(context.runId) && positive(runAttempt), "Run identity is missing");
  assert(context.workflow === "CI", "Unexpected workflow name");
  assert(
    env.GITHUB_WORKFLOW_REF?.startsWith(`${repository}/${WORKFLOW}@`),
    "Unexpected workflow path",
  );
  return {
    repository,
    workflow: WORKFLOW,
    workflowSha: env.GITHUB_WORKFLOW_SHA,
    runId: context.runId,
    runAttempt,
    headSha: context.sha,
  };
}

// Compute recipe sealing reads `git log -1` on these recipes (apps/server/scripts/compute-recipes.ts).
const RECIPE_HISTORY = "apps/server/src/scient/compute/managed-python";

/** The object at `dir` in a root tree, or null when absent. */
async function objectAt(github, repo, tree, dir) {
  let sha = tree;
  for (const name of dir.split("/")) {
    const { data } = await github.rest.git.getTree({ ...repo, tree_sha: sha });
    assert(data.sha === sha && !data.truncated && Array.isArray(data.tree), "Tree is unreadable");
    const entry = data.tree.find((candidate) => candidate.path === name);
    if (!entry) return null;
    assert(SHA.test(entry.sha ?? ""), "Tree is unreadable");
    if (entry.type !== "tree") return `${entry.type}:${entry.sha}`;
    sha = entry.sha;
  }
  return sha;
}

async function commitOf(github, repo, sha) {
  const { data } = await github.rest.git.getCommit({ ...repo, commit_sha: sha });
  const parents = (data.parents ?? []).map((parent) => parent.sha);
  assert(
    data.sha === sha && SHA.test(data.tree?.sha ?? "") && parents.every((p) => SHA.test(p)),
    "Commit identity is missing",
  );
  return { tree: data.tree.sha, parents };
}

/**
 * Records what a successful run tested: the exact content (tree) and the comparison base its
 * change gates used. Queue runs and same-repository PR runs write one. A queue run that reused
 * PR qualification records its source instead of its own lanes.
 */
async function writeReceipt({ github, context, core, needs, env = process.env }) {
  const who = identity(context, env);
  let baseSha;
  if (context.eventName === "merge_group") {
    const group = context.payload.merge_group;
    assert(group?.base_ref === "refs/heads/main", "Not the main merge queue");
    assert(group.head_sha === who.headSha && SHA.test(group.base_sha), "Invalid queue comparison");
    baseSha = group.base_sha;
  } else if (context.eventName === "pull_request") {
    const pr = context.payload.pull_request;
    assert(
      pr?.base?.ref === "main" && pr.base.repo?.full_name === who.repository,
      "Not a pull request into main",
    );
    assert(pr.head?.repo?.full_name === who.repository, "Fork pull requests are never reused");
    assert(SHA.test(pr.base.sha) && SHA.test(pr.head.sha), "Invalid pull request comparison");
  } else {
    throw new Error("Not a pull request or the main merge queue");
  }
  const failures = jobFailures(needs, {
    eventName: context.eventName,
    qualifyingPr: true,
    receipt: true,
  });
  assert(failures.length === 0, `CI qualification is missing: ${failures.join(", ")}`);
  let reusedFrom = null;
  const reused = needs.queue_ci?.outputs?.reused === "true";
  if (reused) {
    assert(context.eventName === "merge_group", "Only queue runs reuse qualification");
    reusedFrom = Number(needs.queue_ci.outputs.source_run_id);
    assert(positive(reusedFrom), "Reused qualification source is missing");
  }
  // A reused run skips Overleaf Windows: the source receipt it verified recorded that pass.
  // A PR or queue run whose change gate proved Overleaf Windows inapplicable also qualifies it.
  const overleafWindows = reused
    ? needs.queue_ci.outputs.overleaf_windows === "true"
    : needs.overleaf_windows?.result === "success" ||
      (needs.overleaf_windows?.result === "skipped" &&
        needs.changes?.result === "success" &&
        needs.changes?.outputs?.windows_overleaf === "false");
  const reports = Object.fromEntries(
    ["web", "server"].map((suite) => [
      suite,
      reused
        ? needs.queue_ci.outputs[`${suite}_reports`] === "true"
        : needs[`test_${suite}`]?.result === "success",
    ]),
  );
  const commit = await commitOf(github, context.repo, who.headSha);
  if (context.eventName === "pull_request") {
    // The gates compared against the main this merge was made on, not the event's base.
    const pr = context.payload.pull_request;
    baseSha = comparisonBase(context.payload, commit.parents);
    if (!(
      commit.parents.length === 2 &&
      commit.parents[0] === baseSha &&
      commit.parents[1] === pr.head.sha
    )) {
      core.info("The tested commit is not a merge of this PR's head; nothing recorded.");
      return false;
    }
  }
  const receipt = {
    schemaVersion: SCHEMA,
    overleafWindows,
    event: context.eventName,
    ...who,
    baseSha,
    treeSha: commit.tree,
    reusedFrom,
    reports,
  };
  fs.mkdirSync(directory(env), { recursive: true });
  fs.writeFileSync(path.join(directory(env), "receipt.json"), JSON.stringify(receipt) + "\n");
  core.info(`Qualified ${who.headSha} (content ${commit.tree}) from ${baseSha}.`);
  return true;
}

/**
 * Reads bounded JSON members without extracting archive paths. The archive may hold only the
 * listed names, each once, and must hold the first; returns each member's bytes by name.
 */
function readArchive(bytes, members, limit, env = process.env) {
  const scratch = fs.mkdtempSync(path.join(env.RUNNER_TEMP || os.tmpdir(), "ci-reuse-archive-"));
  try {
    const archive = path.join(scratch, "artifact.zip");
    fs.writeFileSync(archive, bytes);
    const names = execFileSync("unzip", ["-Z1", archive], {
      encoding: "utf8",
      maxBuffer: 64 * 1024,
      timeout: 30_000,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "pipe"],
    })
      .trim()
      .split("\n");
    assert(
      names.includes(members[0]) &&
        new Set(names).size === names.length &&
        names.every((name) => members.includes(name)),
      "Unexpected archive members",
    );
    return new Map(
      names.map((name) => [
        name,
        execFileSync("unzip", ["-p", archive, name], {
          maxBuffer: limit,
          timeout: 30_000,
          killSignal: "SIGKILL",
          stdio: ["ignore", "pipe", "pipe"],
        }),
      ]),
    );
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function validateVitest(value) {
  assert(value?.success === true, "Vitest did not succeed");
  assert(value.numFailedTests === 0 && value.numFailedTestSuites === 0, "Vitest reports failures");
  assert(
    Number.isSafeInteger(value.numTotalTests) && value.numTotalTests > 0,
    "Vitest report has no tests",
  );
  assert(
    Array.isArray(value.testResults) && value.testResults.length > 0,
    "Vitest suites are missing",
  );
  assert(
    value.testResults.every((suite) => suite.status === "passed" || suite.status === "pending"),
    "Vitest suite failed",
  );
}

function matchesRun(run, current, who, event, headSha) {
  return (
    run.id !== current.id &&
    run.workflow_id === current.workflow_id &&
    run.path === WORKFLOW &&
    run.repository?.full_name === who.repository &&
    run.head_repository?.full_name === who.repository &&
    run.event === event &&
    run.head_sha === headSha &&
    (event !== "merge_group" || run.head_branch?.startsWith("gh-readonly-queue/main/")) &&
    positive(run.id) &&
    positive(run.run_attempt)
  );
}

// Qualification is the run's gates, not its overall result: advisory jobs (ci-check.cjs
// ADVISORY) can still be running, or have failed, after `Check` passed. A cancelled, timed-out
// or not-yet-started run never qualifies, whatever its earlier jobs did.
function qualifyingState(run) {
  return (
    run.status === "in_progress" ||
    (run.status === "completed" && (run.conclusion === "success" || run.conclusion === "failure"))
  );
}

function checkReceipt(receipt, expected) {
  assert(
    receipt !== null &&
      typeof receipt === "object" &&
      Object.keys(receipt).length === RECEIPT_KEYS.length &&
      RECEIPT_KEYS.every((key) => Object.hasOwn(receipt, key)) &&
      Object.entries(expected).every(([key, value]) => receipt[key] === value) &&
      [receipt.headSha, receipt.workflowSha, receipt.baseSha, receipt.treeSha].every((sha) =>
        SHA.test(sha),
      ) &&
      (receipt.reusedFrom === null || positive(receipt.reusedFrom)) &&
      receipt.overleafWindows === true &&
      receipt.reports &&
      Object.keys(receipt.reports).length === 2 &&
      ["web", "server"].every((suite) => typeof receipt.reports[suite] === "boolean"),
    "Qualification receipt differs",
  );
}

/**
 * The newest run of this workflow for one head, when its `Check` and qualification receipt
 * passed, with that receipt. An older run behind a newer unqualified one is never used.
 */
async function qualifiedRun({ github, repo, current, who, event, headSha, env, archiveReader }) {
  const api = github.rest.actions;
  const { data } = await api.listWorkflowRuns({
    ...repo,
    workflow_id: current.workflow_id,
    event,
    head_sha: headSha,
    per_page: 20,
  });
  const run = data.workflow_runs.find((candidate) =>
    matchesRun(candidate, current, who, event, headSha),
  );
  qualified(run && qualifyingState(run), `No qualified exact-content ${event} run`);
  const artifacts = await github.paginate(api.listWorkflowRunArtifacts, {
    ...repo,
    run_id: run.id,
    per_page: 100,
  });
  // "Re-run failed jobs" carries passing jobs into the new attempt under its number, but their
  // artifacts keep the attempt they ran in. A carried job keeps its original start time.
  const latest = await github.paginate(api.listJobsForWorkflowRun, {
    ...repo,
    run_id: run.id,
    filter: "latest",
    per_page: 100,
  });
  const attempts = [];
  for (let attempt = 1; attempt < run.run_attempt; attempt++)
    attempts[attempt] = await github.paginate(api.listJobsForWorkflowRunAttempt, {
      ...repo,
      run_id: run.id,
      attempt_number: attempt,
      per_page: 100,
    });
  const attemptOf = (name) => {
    const matching = latest.filter((job) => job.name === name);
    qualified(
      matching.length === 1 &&
        matching[0].conclusion === "success" &&
        matching[0].run_attempt === run.run_attempt &&
        typeof matching[0].started_at === "string",
      `No single successful ${name} job`,
    );
    const { started_at } = matching[0];
    for (let attempt = 1; attempt < run.run_attempt; attempt++) {
      const earlier = attempts[attempt].filter((job) => job.name === name);
      if (earlier.length === 1 && earlier[0].started_at === started_at) return attempt;
    }
    return run.run_attempt;
  };
  // Returns each JSON member by name; `members` lists what the artifact may hold, first required.
  const downloadMembers = async (name, members, limit) => {
    const matching = artifacts.filter((artifact) => artifact.name === name && !artifact.expired);
    assert(
      matching.length === 1 && positive(matching[0].id),
      `Missing or ambiguous artifact ${name}`,
    );
    const artifact = matching[0];
    assert(
      artifact.size_in_bytes > 0 && artifact.size_in_bytes <= MAX_REPORT,
      `Artifact ${name} is too large`,
    );
    const response = await api.downloadArtifact({
      ...repo,
      artifact_id: artifact.id,
      archive_format: "zip",
    });
    const bytes = Buffer.from(response.data);
    assert(bytes.length > 0 && bytes.length <= MAX_REPORT, `Archive ${name} is too large`);
    if (artifact.digest != null) {
      assert(/^sha256:[a-f0-9]{64}$/.test(artifact.digest), "Unsupported artifact digest");
      assert(
        `sha256:${createHash("sha256").update(bytes).digest("hex")}` === artifact.digest,
        "Artifact digest differs",
      );
    }
    const read = await archiveReader(bytes, members, limit, env);
    return new Map(
      [...read].map(([member, raw]) => {
        assert(Buffer.byteLength(raw) <= limit, "Artifact member is too large");
        return [member, JSON.parse(raw.toString())];
      }),
    );
  };
  const download = async (name, filename, limit) =>
    (await downloadMembers(name, [filename], limit)).get(filename);
  // The receipt is written only when every qualifying job passed; `Check` then also requires the
  // native gates and transfer evidence.
  attemptOf("Check");
  const prefix = event === "merge_group" ? "queue" : "pr";
  const receiptAttempt = attemptOf("Qualification receipt");
  const receipt = await download(
    `ci-${prefix}-qualification-attempt-${receiptAttempt}`,
    "receipt.json",
    64 * 1024,
  );
  // A run that reused its source republished every report from its probe job.
  const reportAttempt = (suite, shard) =>
    attemptOf(
      receipt.reusedFrom === null
        ? `Test ${suite === "web" ? "Web" : "Server"} ${shard}`
        : "Reuse exact CI",
    );
  return { run, receipt, receiptAttempt, download, downloadMembers, reportAttempt };
}

/**
 * A main push lands one or more queue entries. Each entry's queue run must have qualified that
 * exact commit from its first parent, back to the commit main held before the push.
 */
async function pushSegments(probe) {
  // HEADGREEN may merge earlier entries on a later group's green Check, whose gates skip lanes
  // only those entries changed; this push run is then their only qualification against main.
  const { github, repo, who, before } = probe;
  const segments = [];
  for (let head = who.headSha; head !== before;) {
    assert(segments.length < MAX_QUEUE_SEGMENTS, "Push is not covered by queue qualification");
    const segment = await qualifiedRun({ ...probe, event: "merge_group", headSha: head }).catch(
      (error) => {
        if (segments.length === 0 || !(error instanceof Unqualified)) throw error;
        throw new Error(
          `Earlier queue entry lacks successful qualification; HEADGREEN may have merged it on a later group's green Check: ${error.message}`,
        );
      },
    );
    checkReceipt(segment.receipt, {
      schemaVersion: SCHEMA,
      event: "merge_group",
      repository: who.repository,
      workflow: WORKFLOW,
      workflowSha: head,
      runId: segment.run.id,
      runAttempt: segment.receiptAttempt,
      headSha: head,
    });
    const commit = await commitOf(github, repo, head);
    assert(
      commit.tree === segment.receipt.treeSha && commit.parents[0] === segment.receipt.baseSha,
      "Qualification receipt differs",
    );
    segments.push(segment);
    head = segment.receipt.baseSha;
  }
  assert(segments.length > 0, "Push comparison is missing");
  return segments;
}

/**
 * Reuse PR CI only for identical base/content and workflow at the tested commit. Both merges join
 * the same base and head, so change gates and history reads agree, except a path-limited read
 * where both sides changed: it finds the merge itself, whose timestamp differs. Forks run normally.
 */
async function queueSegments(probe) {
  const { github, repo, who, context } = probe;
  const group = context.payload.merge_group;
  assert(
    group?.base_ref === "refs/heads/main" &&
      group.head_sha === who.headSha &&
      SHA.test(group.base_sha),
    "Invalid queue comparison",
  );
  const commit = await commitOf(github, repo, who.headSha);
  assert(
    commit.parents.length === 2 && commit.parents[0] === group.base_sha,
    "Queue commit does not merge one pull request onto its base",
  );
  const prHead = commit.parents[1];
  const head = await commitOf(github, repo, prHead);
  if (head.tree !== commit.tree) {
    const recipes = (tree) => objectAt(github, repo, tree, RECIPE_HISTORY);
    const merged = await recipes(commit.tree);
    const base = await recipes((await commitOf(github, repo, group.base_sha)).tree);
    assert(
      merged === base || merged === (await recipes(head.tree)),
      "Main and the pull request both changed Compute recipes",
    );
  }
  const segment = await qualifiedRun({ ...probe, event: "pull_request", headSha: prHead });
  checkReceipt(segment.receipt, {
    schemaVersion: SCHEMA,
    event: "pull_request",
    repository: who.repository,
    workflow: WORKFLOW,
    runId: segment.run.id,
    runAttempt: segment.receiptAttempt,
    baseSha: group.base_sha,
    treeSha: commit.tree,
    reusedFrom: null,
  });
  assert(segment.receipt.workflowSha === segment.receipt.headSha, "Qualification receipt differs");
  const tested = await commitOf(github, repo, segment.receipt.headSha);
  assert(
    tested.tree === commit.tree &&
      tested.parents.length === 2 &&
      tested.parents[0] === group.base_sha &&
      tested.parents[1] === prHead,
    "The PR run tested other content",
  );
  return [segment];
}

/** Any missing evidence selects ordinary CI. Downloaded data is never executed. */
async function restore({ github, context, core, env = process.env, archiveReader = readArchive }) {
  core.setOutput("candidate", "false");
  const push = context.eventName === "push" && context.ref === "refs/heads/main";
  if (!push && context.eventName !== "merge_group") return;
  let output;
  try {
    const who = identity(context, env);
    const before = push ? context.payload.before : undefined;
    if (push) assert(SHA.test(before), "Push comparison is missing");
    output = directory(env);
    fs.rmSync(output, { recursive: true, force: true });
    const api = github.rest.actions;
    const repo = context.repo;
    const { data: current } = await api.getWorkflowRun({ ...repo, run_id: who.runId });
    assert(
      current.id === who.runId &&
        current.path === WORKFLOW &&
        current.event === context.eventName &&
        (push
          ? current.head_branch === "main"
          : current.head_branch?.startsWith("gh-readonly-queue/main/")) &&
        current.head_sha === who.headSha &&
        current.repository?.full_name === who.repository &&
        current.head_repository?.full_name === who.repository &&
        positive(current.workflow_id),
      "Current workflow identity differs",
    );
    const probe = { github, repo, current, who, context, before, env, archiveReader };
    const segments = push ? await pushSegments(probe) : await queueSegments(probe);
    // The newest segment tested the final content; its reports describe this run's tree.
    const [source] = segments;
    if (push)
      assert(source.receipt.workflowSha === who.workflowSha, "Qualification receipt differs");
    const staged = new Map();
    if (source.receipt.reports.server) {
      // Runs since T3's per-scenario report also carry its rows; older runs hold only the result.
      const transfer = await source.downloadMembers(
        "thread-transfer-results",
        [TRANSFER_RESULT, TRANSFER_SCENARIOS],
        64 * 1024,
      );
      validateResult(transfer.get(TRANSFER_RESULT));
      staged.set(TRANSFER_RESULT, transfer.get(TRANSFER_RESULT));
      if (transfer.has(TRANSFER_SCENARIOS)) {
        validateScenarios(transfer.get(TRANSFER_SCENARIOS));
        staged.set(TRANSFER_SCENARIOS, transfer.get(TRANSFER_SCENARIOS));
      }
    }
    for (const [suite, count] of Object.entries(SHARDS)) {
      if (!source.receipt.reports[suite]) continue;
      for (let shard = 1; shard <= count; shard++) {
        const filename = `vitest-${suite}-${shard}.json`;
        const report = await source.download(
          `vitest-${suite}-${shard}-attempt-${source.reportAttempt(suite, shard)}`,
          filename,
          MAX_REPORT,
        );
        validateVitest(report);
        staged.set(filename, report);
      }
    }
    // Recheck every source after downloads, in case one was rerun meanwhile.
    for (const { run } of segments) {
      const { data: latest } = await api.getWorkflowRun({ ...repo, run_id: run.id });
      assert(
        matchesRun(latest, current, who, run.event, run.head_sha) &&
          qualifyingState(latest) &&
          latest.run_attempt === run.run_attempt,
        "Source run changed during reuse",
      );
    }
    fs.mkdirSync(output, { recursive: true });
    for (const [filename, value] of staged)
      fs.writeFileSync(path.join(output, filename), JSON.stringify(value) + "\n");
    core.setOutput("source_run_id", String(source.run.id));
    core.setOutput(
      "source_url",
      `https://github.com/${who.repository}/actions/runs/${source.run.id}`,
    );
    core.setOutput("source_event", source.run.event);
    core.setOutput("overleaf_windows", String(source.receipt.overleafWindows));
    for (const suite of ["web", "server"])
      core.setOutput(`${suite}_reports`, String(source.receipt.reports[suite]));
    core.setOutput("candidate", "true");
  } catch (error) {
    try {
      if (output) fs.rmSync(output, { recursive: true, force: true });
    } catch {
      // A filesystem failure must still leave the candidate output false.
    }
    core.info(
      `Running full CI: ${error instanceof Error ? error.message : "qualification unavailable"}`,
    );
  }
}

module.exports = { writeReceipt, restore, readArchive, SHARDS };
