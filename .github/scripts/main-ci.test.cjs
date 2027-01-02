const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { REQUIRED, mainVerdict } = require("./main-ci.cjs");
const { report } = require("./main-ci-issue.cjs");

const REPO = "ScientFactory/scient-desktop";
const SHA = "a".repeat(40);
const WORKFLOWS = path.join(__dirname, "../workflows");
const [CI, DOCUMENTATION, PROVENANCE] = Object.keys(REQUIRED);
/** A first attempt of a push run that passed, unless `fields` say otherwise. */
const run = (id, workflow = CI, fields = {}) => ({
  id,
  event: "push",
  head_sha: SHA,
  head_branch: "main",
  path: workflow,
  repository: { full_name: REPO },
  head_repository: { full_name: REPO },
  run_attempt: 1,
  status: "completed",
  conclusion: "success",
  html_url: `https://github.com/${REPO}/actions/runs/${id}`,
  ...fields,
});
const red = { conclusion: "failure" };
const running = { status: "in_progress", conclusion: null };
const waiting = { status: "pending", conclusion: null };
const cancelled = { conclusion: "cancelled" };
const nightly = { event: "schedule" };
const manual = { event: "workflow_dispatch" };
const rerun = { run_attempt: 2 };
/** The other two required workflows, which passed. */
const others = [run(1, DOCUMENTATION), run(2, PROVENANCE)];

/** Answers as GitHub's API does, one workflow at a time in pages of 100. `totals` overrides a count. */
const pages =
  (runs, totals = {}) =>
  async (workflow, page) => {
    const own = runs.filter((entry) => entry.path === workflow);
    return {
      total_count: totals[workflow] ?? own.length,
      workflow_runs: own.slice((page - 1) * 100, page * 100),
    };
  };
const judge = (runs, totals) =>
  mainVerdict({ listPage: pages(runs, totals), sha: SHA, repository: REPO });
const verdict = async (runs) => (await judge(runs)).verdict;

test("a commit passes only when every run of the three required workflows did", async () => {
  for (const [name, runs, expected] of [
    ["no run", [], "none"],
    ["three green pushes", [...others, run(3)], "green"],
    ["CI alone", [run(3)], "none"],
    ["no CI", others, "none"],
    ["a red push", [...others, run(3, CI, red)], "red"],
    ["a timed-out push", [...others, run(3, CI, { conclusion: "timed_out" })], "red"],
    [
      "red Documentation beside green CI",
      [run(1, DOCUMENTATION, red), run(2, PROVENANCE), run(3)],
      "red",
    ],
    [
      "red provenance beside green CI",
      [run(1, DOCUMENTATION), run(2, PROVENANCE, red), run(3)],
      "red",
    ],
    // Another run never clears a failure, whenever it ran and whatever its number.
    [
      "a failed nightly, then a green rerun of the push",
      [...others, run(3, CI, rerun), run(4, CI, { ...nightly, ...red })],
      "red",
    ],
    [
      "a failed manual run after a green push",
      [...others, run(3), run(4, CI, { ...manual, ...red })],
      "red",
    ],
    [
      "a failed push, then a green nightly",
      [...others, run(3, CI, red), run(4, CI, nightly)],
      "red",
    ],
    [
      "a failed nightly whose own rerun passed",
      [...others, run(3), run(4, CI, { ...nightly, ...rerun })],
      "green",
    ],
    // Outstanding runs leave it open; a failure does not wait for them.
    ["a push still running", [...others, run(3, CI, running)], "pending"],
    ["a push still waiting its turn", [...others, run(3, CI, waiting)], "pending"],
    [
      "a nightly running after a green push",
      [...others, run(3), run(4, CI, { ...nightly, ...running })],
      "pending",
    ],
    ["a rerun of a failed push", [...others, run(3, CI, { ...rerun, ...running })], "pending"],
    [
      "Documentation still running",
      [run(1, DOCUMENTATION, running), run(2, PROVENANCE), run(3)],
      "pending",
    ],
    [
      "a failed push beside a running nightly",
      [...others, run(3, CI, red), run(4, CI, { ...nightly, ...running })],
      "red",
    ],
    // A cancelled run is no result, and only its own rerun gives one.
    ["a push that a newer one replaced", [...others, run(3, CI, cancelled)], "none"],
    [
      "a cancelled nightly after a green push",
      [...others, run(3), run(4, CI, { ...nightly, ...cancelled })],
      "none",
    ],
    [
      "a cancelled push and a green manual run",
      [...others, run(3, CI, cancelled), run(4, CI, manual)],
      "none",
    ],
    ["a cancelled rerun", [...others, run(3, CI, { ...rerun, ...cancelled })], "none"],
    ["a cancelled push that passed when rerun", [...others, run(3, CI, rerun)], "green"],
    [
      "a cancelled nightly beside a failed push",
      [...others, run(3, CI, red), run(4, CI, { ...nightly, ...cancelled })],
      "red",
    ],
    [
      "a cancelled nightly beside a running push",
      [...others, run(3, CI, running), run(4, CI, { ...nightly, ...cancelled })],
      "pending",
    ],
  ]) {
    assert.equal(await verdict(runs), expected, name);
    assert.equal(await verdict(runs.toReversed()), expected, `${name}, reversed`);
  }
});

test("only this repository's main runs of the exact commit count", async () => {
  for (const [name, fields] of [
    ["a pull request run of the commit", { event: "pull_request" }],
    ["a manual run on another branch", { ...manual, head_branch: "x" }],
    ["another commit", { head_sha: "b".repeat(40) }],
    ["a workflow that is not required", { path: ".github/workflows/other.yml" }],
    ["a fork", { head_repository: { full_name: "someone/fork" } }],
  ]) {
    assert.equal(await verdict([...others, run(3, CI, fields)]), "none", name);
    assert.equal(
      await verdict([...others, run(3), run(4, CI, { ...fields, ...red })]),
      "green",
      name,
    );
  }
});

test("a verdict needs every run GitHub counts, and says what is missing", async () => {
  const manuals = Array.from({ length: 100 }, (_, index) => run(100 + index, CI, manual));
  assert.equal(await verdict([...others, ...manuals, run(3)]), "green");
  assert.equal(await verdict([...others, ...manuals, run(3, CI, red)]), "red");
  for (const [name, runs, total, reason] of [
    ["fewer than it counts", [run(3)], 2, "GitHub listed 1 of its 2 CI runs"],
    ["a full page and no more", manuals, 101, "GitHub listed 100 of its 101 CI runs"],
    // One was added between two pages, which moved another to the next page.
    ["the same run twice", [...manuals, manuals[99]], 101, "GitHub listed 100 of its 101 CI runs"],
    ["no run", [], 0, "CI has no run"],
    ["a cancelled run", [run(3, CI, cancelled)], 1, `CI was cancelled: ${run(3).html_url}`],
  ]) {
    const result = await judge([...others, ...runs], { [CI]: total });
    assert.equal(result.verdict, "none", name);
    assert.deepEqual(result.missing, [reason], name);
  }
});

test("the required workflows exist under these names, and all three report to the issue", () => {
  const read = (file) => fs.readFileSync(path.join(WORKFLOWS, path.basename(file)), "utf8");
  for (const [file, name] of Object.entries(REQUIRED))
    assert.match(read(file), new RegExp(`^name: ${name}$`, "m"));
  const names = Object.values(REQUIRED).join(", ");
  assert.ok(read("main-ci-issue.yml").includes(`workflows: [${names}]`));
});

test("the releases' command succeeds only for a green commit", (t) => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "main-ci-"));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  const check = (runs, sha = SHA) => {
    for (const workflow of Object.keys(REQUIRED))
      for (const page of [1, 2]) {
        const own = runs?.filter((entry) => entry.path === workflow) ?? [];
        fs.writeFileSync(
          path.join(bin, `${path.basename(workflow)}.${page}`),
          JSON.stringify({
            total_count: own.length,
            workflow_runs: own.slice((page - 1) * 100, page * 100),
          }),
        );
      }
    // repos/<owner>/<name>/actions/workflows/<file>/runs?...&page=<n>
    const file = `$(echo "$2" | cut -d/ -f6).\${2##*page=}`;
    const answer = runs === null ? "exit 1" : `cat "${bin}/${file}"`;
    fs.writeFileSync(path.join(bin, "gh"), `#!/bin/sh\n${answer}\n`, { mode: 0o755 });
    return spawnSync(process.execPath, [path.join(__dirname, "main-ci.cjs"), sha], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: REPO },
    });
  };
  const padding = Array.from({ length: 100 }, (_, index) => run(100 + index, CI, manual));
  const green = check([...others, ...padding, run(3)]);
  assert.equal(green.status, 0, green.stderr);
  assert.equal(green.stdout, "green\n");
  for (const [runs, expected] of [
    [[...others, ...padding, run(3, CI, red)], "red\n"],
    [[...others, run(3, CI, running)], "pending\n"],
    [[], "none\n"],
  ]) {
    const result = check(runs);
    assert.equal(result.status, 1, expected);
    assert.equal(result.stdout, expected);
  }
  for (const [name, result] of [
    ["GitHub does not answer", check(null)],
    ["a branch name", check([...others, run(3)], "main")],
  ]) {
    assert.equal(result.status, 1, name);
    assert.equal(result.stdout, "", name);
  }
});

test("the scheduled candidate waits for a pending commit and stops at an undecided or red one", (t) => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "main-ci-wait-"));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  const workflow = fs.readFileSync(
    path.join(__dirname, "../workflows/scheduled-stable-candidate.yml"),
    "utf8",
  );
  const script = workflow
    .split("- name: Wait for successful CI on the exact current main commit\n")[1]
    .split("        run: |\n")[1]
    .split("\n")
    .slice(0, 30)
    .filter((line) => line.startsWith("          "))
    .map((line) => line.slice(10))
    .join("\n");
  fs.writeFileSync(path.join(bin, "sleep"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  // Answers with the next verdict; the last one repeats.
  fs.writeFileSync(
    path.join(bin, "node"),
    `#!/bin/sh
line="$(head -n 1 "${bin}/verdicts")"
if [ "$(wc -l < "${bin}/verdicts")" -gt 1 ]; then
  tail -n +2 "${bin}/verdicts" > "${bin}/next"
  mv "${bin}/next" "${bin}/verdicts"
fi
echo "$line"
test "$line" = green
`,
    { mode: 0o755 },
  );
  const wait = (...verdicts) => {
    fs.writeFileSync(path.join(bin, "verdicts"), `${verdicts.join("\n")}\n`);
    return spawnSync("bash", ["-c", script], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SOURCE_SHA: SHA },
    });
  };
  assert.equal(wait("green").status, 0);
  assert.equal(wait("none", "pending", "pending", "green").status, 0);
  assert.notEqual(wait("pending", "red").status, 0);
  assert.match(wait("none").stderr, /has no result/);
  assert.match(wait("pending").stderr, /Timed out/);
  assert.notEqual(wait("").status, 0);
});

test("every release path asks the shared rule", () => {
  for (const name of ["promote-release", "release", "scheduled-stable-candidate"]) {
    const workflow = fs.readFileSync(path.join(WORKFLOWS, `${name}.yml`), "utf8");
    assert.match(workflow, /node \.github\/scripts\/main-ci\.cjs "\$SOURCE_SHA"/, name);
    assert.doesNotMatch(workflow, /--workflow ci\.yml/, name);
  }
});

/**
 * Main as commits c0 (oldest), c1, ...: `commits` gives each one's CI run, or null for none. Every
 * commit's other two workflows passed.
 */
function main(commits) {
  const sha = (index) => index.toString(16).padStart(40, "0");
  const runs = [];
  const issues = [];
  const hidden = new Set();
  const add = (index, fields, workflow = CI) => {
    runs.push(run(runs.length + 1, workflow, { head_sha: sha(index), ...fields }));
    return runs.at(-1);
  };
  const land = (fields) => {
    const index = commits.length;
    commits.push(index);
    add(index, {}, DOCUMENTATION);
    add(index, {}, PROVENANCE);
    return fields && add(index, fields);
  };
  for (const fields of commits.splice(0)) land(fields);
  const github = {
    rest: {
      actions: {
        listWorkflowRuns: async ({ workflow_id, head_sha, event, page = 1 }) => {
          const workflow = `.github/workflows/${workflow_id}`;
          const listed = runs.filter(
            (entry) =>
              (!head_sha || entry.head_sha === head_sha) && (!event || entry.event === event),
          );
          // GitHub lists the newest first.
          const data = await pages(listed.toReversed())(workflow, page);
          const workflow_runs = data.workflow_runs.filter((entry) => !hidden.has(entry));
          return { data: { ...data, workflow_runs } };
        },
        listJobsForWorkflowRun: "jobs",
      },
      git: { getRef: async () => ({ data: { object: { sha: sha(commits.length - 1) } } }) },
      repos: {
        getCommit: async ({ ref }) => {
          const index = Number.parseInt(ref, 16);
          return {
            data: {
              commit: {
                message: `Merge pull request #${100 + index} from x/y\n\nTitle @all`,
                committer: { date: new Date(0).toISOString() },
              },
              parents: index ? [{ sha: sha(index - 1) }, { sha: "f".repeat(40) }] : [],
            },
          };
        },
      },
      issues: {
        listForRepo: "issues",
        create: async ({ title, body }) =>
          issues.push({
            number: issues.length + 1,
            title,
            body,
            state: "open",
            user: { login: "github-actions[bot]" },
          }),
        update: async ({ issue_number, owner: _owner, repo: _repo, ...fields }) =>
          Object.assign(
            issues.find((issue) => issue.number === issue_number),
            fields,
          ),
      },
    },
    paginate: async (method) =>
      method === "issues"
        ? issues.filter((issue) => issue.state === "open")
        : [
            { name: "Test Web 3", conclusion: "failure" },
            { name: "Check", conclusion: "failure" },
            { name: "Lint", conclusion: "success" },
          ],
  };
  const context = { repo: { owner: "ScientFactory", repo: "scient-desktop" } };
  return {
    runs,
    issues,
    add,
    hide: (entry) => hidden.add(entry),
    land,
    // `minutes` after the newest commit landed.
    report: (minutes = 60) =>
      report({ github, context, core: { info: () => {} }, now: minutes * 60_000 }),
    states: () => issues.map((issue) => issue.state),
  };
}

test("one issue names the failed runs and everything landed since the last green commit", async () => {
  // c1 passed; c2 was replaced by c3, which failed; c4 is still running.
  const f = main([{}, {}, cancelled, red, running]);
  await f.report();
  assert.deepEqual(f.states(), ["open"]);
  const [issue] = f.issues;
  assert.match(issue.body, /^Main commit 0+3 failed:$/m);
  assert.match(issue.body, /^- \[CI\]\(\S+\): `Test Web 3`$/m);
  assert.match(issue.body, /Landed since 0+1,.*may be the cause/);
  assert.deepEqual(issue.body.match(/#\d+/g), ["#103", "#102"]);
  assert.ok(!issue.body.includes("@"), "nobody is mentioned, and no title is repeated");

  // A later failure updates the same issue.
  f.land(red);
  await f.report();
  assert.deepEqual(f.states(), ["open"]);
  assert.deepEqual(issue.number, 1);
  assert.deepEqual(f.issues[0].body.match(/#\d+/g), ["#105", "#104", "#103", "#102"]);

  f.land({});
  await f.report();
  f.land(red);
  await f.report();
  assert.deepEqual(f.states(), ["closed", "open"]);
});

test("the issue stays open until the newest commit itself passes", async () => {
  const f = main([{}]);
  const failed = f.land(red);
  await f.report();
  const newest = f.land(running);
  // The older commit's rerun passes while the newest one is still undecided.
  Object.assign(failed, rerun, { conclusion: "success" });
  await f.report();
  assert.deepEqual(f.states(), ["open"]);
  Object.assign(newest, { status: "completed", conclusion: "success" });
  await f.report();
  assert.deepEqual(f.states(), ["closed"]);
});

test("the newest finished full run keeps the issue open until it, or the next one, passes", async () => {
  const f = main([{}]);
  const failed = f.add(0, { ...nightly, ...running });
  f.land({});
  await f.report();
  assert.deepEqual(f.issues, []);
  // It fails after a newer push has passed.
  Object.assign(failed, { status: "completed" }, red);
  await f.report();
  assert.deepEqual(f.states(), ["open"]);
  assert.match(f.issues[0].body, /newest full CI run\]\(\S+\) \(nightly\), on 0+0, has not passed/);
  assert.doesNotMatch(f.issues[0].body, /has no result|failed:/);
  // Neither a newer push, nor the next nightly while it runs, nor its own rerun before it ends.
  f.land({});
  const next = f.add(2, { ...nightly, ...running });
  await f.report();
  Object.assign(failed, rerun, running);
  await f.report();
  assert.deepEqual(f.states(), ["open"]);
  Object.assign(next, { status: "completed", conclusion: "success" });
  await f.report();
  assert.deepEqual(f.states(), ["closed"]);

  const again = main([{}]);
  const cleared = again.add(0, { ...nightly, ...red });
  again.land({});
  await again.report();
  Object.assign(cleared, rerun, { conclusion: "success" });
  await again.report();
  assert.deepEqual(again.states(), ["closed"]);

  // A manual run counts as a nightly does, whichever came last.
  const byHand = main([{}]);
  byHand.add(0, nightly);
  byHand.add(0, { ...manual, ...red });
  byHand.land({});
  await byHand.report();
  assert.match(byHand.issues[0].body, /newest full CI run\]\(\S+\) \(manual\), on 0+0/);
  byHand.add(1, nightly);
  await byHand.report();
  assert.deepEqual(byHand.states(), ["closed"]);
});

test("a full run GitHub counts but does not list closes nothing", async () => {
  const f = main([{}]);
  const failed = f.add(0, { ...nightly, ...red });
  f.land({});
  await f.report();
  // However many newer runs have not finished.
  for (let count = 0; count < 6; count++) f.add(1, { ...nightly, ...running });
  await f.report();
  assert.deepEqual(f.states(), ["open"]);
  f.hide(failed);
  await assert.rejects(f.report(), /listed 6 of its newest schedule runs/);
  assert.deepEqual(f.states(), ["open"]);
});

test("it names each failed workflow, and says when the push's CI passed", async () => {
  const f = main([{}, {}]);
  f.add(1, { ...nightly, ...red });
  await f.report();
  assert.match(f.issues[0].body, /^- \[CI \(nightly\)\]/m);
  assert.match(f.issues[0].body, /CI passed for the push of this same commit/);
  assert.doesNotMatch(f.issues[0].body, /newest full CI run/, "it is named once");

  const links = main([{}, {}]);
  links.runs.findLast((entry) => entry.path === DOCUMENTATION).conclusion = "failure";
  await links.report();
  assert.match(links.issues[0].body, /^- \[Documentation\]/m);
  assert.doesNotMatch(links.issues[0].body, /CI passed for the push/);
});

test("a newest commit without a result is reported, but not before its runs can appear", async () => {
  const lost = main([{}, null]);
  await lost.report(5);
  assert.deepEqual(lost.issues, []);
  await lost.report(15);
  assert.match(lost.issues[0].body, /0+1, has no result:\n\n- CI has no run\n/);
  lost.add(1, manual);
  await lost.report();
  assert.deepEqual(lost.states(), ["closed"]);

  // Behind a failure, both are said.
  const both = main([{}, red, cancelled]);
  await both.report();
  assert.match(
    both.issues[0].body,
    /commit 0+1 failed:[^]*newest main commit, 0+2, has no result:\n\n- CI was cancelled: /,
  );
});

test("a green or undecided main opens nothing, and a red one without a green commit says so", async () => {
  for (const commits of [[{}], [{}, running], [{}, waiting]]) {
    const f = main(commits);
    await f.report();
    assert.deepEqual(f.issues, []);
  }
  const f = main([red, red]);
  await f.report();
  assert.match(f.issues[0].body, /No commit that passed was found\. The newest 2/);
});

test("an issue someone else opened with the same marker is left alone", async () => {
  const f = main([{}]);
  f.issues.push({
    number: 9,
    state: "open",
    body: "<!-- main-ci-issue -->",
    user: { login: "someone" },
  });
  await f.report();
  assert.deepEqual(f.states(), ["open"]);
});
