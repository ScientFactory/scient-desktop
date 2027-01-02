// SCIENT-FORK:START — one answer to "did this exact main commit pass?", for releases and for the
// issue about main. Runs of pull requests never count: they tested a merge that is not the commit.
"use strict";

const { execFileSync } = require("node:child_process");
const path = require("node:path");

// What main's protection requires of a pull request, by workflow.
const REQUIRED = {
  ".github/workflows/ci.yml": "CI",
  ".github/workflows/documentation.yml": "Documentation",
  ".github/workflows/scient-upstream-provenance.yml": "Scient Upstream Provenance",
};
const MAIN_EVENTS = ["push", "schedule", "workflow_dispatch"];
const PAGE = 100;

/** Every run of one workflow for a commit, from `listPage(workflow, page)`, with GitHub's own count. */
async function readRuns(listPage, workflow) {
  const runs = new Map();
  for (let page = 1; ; page++) {
    const { total_count, workflow_runs } = await listPage(workflow, page);
    for (const run of workflow_runs) runs.set(run.id, run);
    if (runs.size === total_count || workflow_runs.length < PAGE)
      return { runs: [...runs.values()], total: total_count };
  }
}

/**
 * `red` when a required run failed, `pending` while one is outstanding, `none` for the reasons in
 * `missing`, else `green`. Order and time never matter: only a rerun of a run that failed or was
 * cancelled replaces its result.
 */
async function mainVerdict({ listPage, sha, repository }) {
  const own = [];
  const missing = [];
  for (const [workflow, name] of Object.entries(REQUIRED)) {
    const { runs, total } = await readRuns(listPage, workflow);
    const counted = runs.filter(
      (run) =>
        run.head_sha === sha &&
        run.head_branch === "main" &&
        run.path === workflow &&
        run.repository?.full_name === repository &&
        run.head_repository?.full_name === repository &&
        MAIN_EVENTS.includes(run.event),
    );
    own.push(...counted);
    if (runs.length !== total)
      missing.push(`GitHub listed ${runs.length} of its ${total} ${name} runs`);
    else if (!counted.length) missing.push(`${name} has no run`);
    // Cancelled is no result, even if a job had already failed in it.
    for (const run of counted)
      if (run.conclusion === "cancelled") missing.push(`${name} was cancelled: ${run.html_url}`);
  }
  const failed = own.filter(
    (run) => run.status === "completed" && !["success", "cancelled"].includes(run.conclusion),
  );
  const outstanding = own.some((run) => run.status !== "completed");
  const verdict = failed.length
    ? "red"
    : outstanding
      ? "pending"
      : missing.length
        ? "none"
        : "green";
  return { verdict, failed, missing, runs: own };
}

module.exports = { PAGE, REQUIRED, mainVerdict };

const runsPath = (repository, workflow, sha, page) =>
  `repos/${repository}/actions/workflows/${path.basename(workflow)}/runs?head_sha=${sha}&per_page=${PAGE}&page=${page}`;

// `main-ci.cjs <sha>` prints the verdict and succeeds only on `green`.
async function main(sha, repository) {
  if (!/^[a-f0-9]{40}$/.test(sha) || !repository)
    throw new Error("Usage: GITHUB_REPOSITORY=owner/name main-ci.cjs <full commit SHA>");
  const listPage = async (workflow, page) =>
    JSON.parse(
      execFileSync("gh", ["api", runsPath(repository, workflow, sha, page)], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      }),
    );
  const { verdict, failed, missing } = await mainVerdict({ listPage, sha, repository });
  console.log(verdict);
  console.error(`Main commit ${sha}: ${verdict}`);
  for (const run of failed) console.error(`${REQUIRED[run.path]} failed: ${run.html_url}`);
  for (const reason of missing) console.error(reason);
  if (verdict !== "green") process.exitCode = 1;
}
if (require.main === module)
  main(process.argv[2] ?? "", process.env.GITHUB_REPOSITORY).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
// SCIENT-FORK:END
