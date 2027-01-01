"use strict";

const path = require("node:path");

const { PAGE, REQUIRED, mainVerdict } = require("./main-ci.cjs");

const MARKER = "<!-- main-ci-issue -->";
const AUTHOR = "github-actions[bot]";
const TITLE = "CI on main needs attention";
// How far back to look for the last green commit.
const MAX_COMMITS = 50;
// A push made moments ago may have no runs yet.
const RUNS_APPEAR_MS = 10 * 60 * 1000;

/** Main's newest commits with their verdicts, newest first, down to the last green one. */
async function mainCommits({ github, repo }) {
  const repository = `${repo.owner}/${repo.repo}`;
  const { data: ref } = await github.rest.git.getRef({ ...repo, ref: "heads/main" });
  const commits = [];
  for (let sha = ref.object.sha; sha && commits.length < MAX_COMMITS;) {
    const head_sha = sha;
    const listPage = async (workflow, page) => {
      const input = { workflow_id: path.basename(workflow), head_sha, per_page: PAGE, page };
      return (await github.rest.actions.listWorkflowRuns({ ...repo, ...input })).data;
    };
    const { data } = await github.rest.repos.getCommit({ ...repo, ref: sha });
    commits.push({
      sha,
      commit: data.commit,
      ...(await mainVerdict({ listPage, sha, repository })),
    });
    if (commits.at(-1).verdict === "green") break;
    sha = data.parents[0]?.sha;
  }
  return commits;
}

/**
 * The newest finished full run, nightly or manual, unless it passed. Only those cover the Intel Mac
 * and the WSL installer, so a green push says nothing about them. One being rerun has not passed.
 */
async function unresolvedFullRun({ github, repo }) {
  const runs = [];
  for (const event of ["schedule", "workflow_dispatch"]) {
    const input = { workflow_id: "ci.yml", branch: "main", event, per_page: PAGE };
    const { data } = await github.rest.actions.listWorkflowRuns({ ...repo, ...input });
    if (data.workflow_runs.length < Math.min(data.total_count, input.per_page))
      throw new Error(`GitHub listed ${data.workflow_runs.length} of its newest ${event} runs`);
    runs.push(...data.workflow_runs);
  }
  const [newest] = runs
    .filter((run) => run.status === "completed" || run.run_attempt > 1)
    .toSorted((a, b) => b.id - a.id);
  return newest?.conclusion === "success" ? undefined : newest;
}

const KIND = { push: "", schedule: " (nightly)", workflow_dispatch: " (manual)" };

function failureLines(commits, jobs) {
  const at = commits.findIndex(({ verdict }) => verdict === "red");
  const { sha, failed, runs } = commits[at];
  const passed = commits.at(-1).verdict === "green" ? commits.at(-1) : null;
  const landed = commits.slice(at, passed ? -1 : undefined).map((entry) => {
    const number = /^Merge pull request #(\d+) /.exec(entry.commit.message)?.[1];
    return `- ${number ? `#${number}` : entry.sha}`;
  });
  const pushPassed = runs.some(
    (run) => REQUIRED[run.path] === "CI" && run.event === "push" && run.conclusion === "success",
  );
  return [
    `Main commit ${sha} failed:`,
    "",
    ...failed.map(
      (run) =>
        `- [${REQUIRED[run.path]}${KIND[run.event]}](${run.html_url}): ${jobs.get(run.id).join(", ") || "see the run"}`,
    ),
    "",
    ...(pushPassed && failed.every((run) => run.event !== "push")
      ? [
          "CI passed for the push of this same commit, so look first for a flaky test, a change outside the repository, or something only the failed run checks.",
          "",
        ]
      : []),
    passed
      ? `Landed since ${passed.sha}, the last commit that passed. One of these may be the cause:`
      : `No commit that passed was found. The newest ${landed.length} that landed, as candidates:`,
    "",
    ...landed,
    "",
    "For a failure listed in the flake register, rerun the failed jobs: only that clears this commit. Fix or revert anything else.",
    "",
  ];
}

/** Opens, updates or closes the one issue, from main's state now rather than the event. */
async function report({ github, context, core, now = Date.now() }) {
  const { repo } = context;
  const commits = await mainCommits({ github, repo });
  const [head] = commits;
  const fullRun = await unresolvedFullRun({ github, repo });
  const issues = await github.paginate(github.rest.issues.listForRepo, {
    ...repo,
    state: "open",
    creator: AUTHOR,
    per_page: 100,
  });
  const open = issues.find(
    (issue) => issue.user?.login === AUTHOR && issue.body?.startsWith(MARKER),
  );
  const issue = { ...repo, issue_number: open?.number };
  if (head.verdict === "green" && !fullRun) {
    if (open)
      await github.rest.issues.update({ ...issue, state: "closed", state_reason: "completed" });
    return core.info(`Main passes at ${head.sha}.`);
  }
  const red = commits.find(({ verdict }) => verdict === "red");
  const untested =
    head.verdict === "none" && now - Date.parse(head.commit.committer.date) > RUNS_APPEAR_MS;
  if (!red && !untested && !fullRun) return core.info(`Nothing has decided ${head.sha} yet.`);
  const lines = [MARKER];
  if (red) {
    const jobs = new Map();
    for (const { id } of red.failed) {
      const list = await github.paginate(github.rest.actions.listJobsForWorkflowRun, {
        ...repo,
        run_id: id,
        filter: "latest",
        per_page: 100,
      });
      const broken = list.filter(
        ({ name, conclusion }) => ["failure", "timed_out"].includes(conclusion) && name !== "Check",
      );
      jobs.set(
        id,
        broken.map(({ name }) => `\`${name}\``),
      );
    }
    lines.push(...failureLines(commits, jobs));
  }
  if (untested)
    lines.push(
      `The newest main commit, ${head.sha}, has no result:`,
      "",
      ...head.missing.map((reason) => `- ${reason}`),
      "",
      "Rerun a cancelled run. If only CI has no run, start it with `gh workflow run ci.yml --ref main`. Otherwise land another commit.",
      "",
    );
  if (fullRun && !red?.failed.some((run) => run.id === fullRun.id))
    lines.push(
      `[The newest full CI run](${fullRun.html_url})${KIND[fullRun.event]}, on ${fullRun.head_sha}, has not passed. It also covers the Intel Mac and the WSL installer, which pushes leave out. Rerun its failed jobs, or fix the cause before the next night. Newer commits that passed can still be released.`,
      "",
    );
  lines.push(
    "No release can start from a commit that has not passed.",
    "This issue updates itself, and closes when the newest main commit and the newest full run have passed.",
  );
  const body = lines.join("\n");
  if (!open) await github.rest.issues.create({ ...repo, title: TITLE, body });
  else if (open.body !== body) await github.rest.issues.update({ ...issue, body });
  core.info(`Main needs attention at ${head.sha}.`);
}

module.exports = { report };
