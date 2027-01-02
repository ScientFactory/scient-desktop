// SCIENT-FORK:START — one required gate covers upstream lanes and Scient qualification.
const GATED = {
  rust: ["rust"],
  ghostty: ["ghostty"],
  release_smoke: ["release_smoke"],
  mobile_native_static_analysis: ["mobile_native"],
  overleaf_windows: ["windows_overleaf"],
  compute_native: ["compute_changed"],
  windows_packaging: ["windows_changed"],
  remote_server_packaging: ["remote_server_changed"],
  linux_packaging: ["linux_changed"],
};
const STANDARD = ["changes", "lint", "build", "test", "test_web", "test_server"];
const REPLACED_BY_NOTES = [
  "test",
  "test_web",
  "test_server",
  "windows_packaging",
  "remote_server_packaging",
];
const JOBS = [
  "fork_archives",
  "release_notes",
  "test_growth_cases",
  "test_growth",
  ...STANDARD,
  ...Object.keys(GATED),
];
// Evidence and upkeep only: these run beside the gate and never block a merge.
const ADVISORY = ["overleaf_macos", "main_git"];

function jobFailures(needs, eventName) {
  // Main and nightly runs run every lane; only PR gates may narrow them.
  const gates =
    eventName === "pull_request" && needs.changes?.result === "success"
      ? (needs.changes.outputs ?? {})
      : {};
  const notesOnly = gates.notes_only === "true";
  const errors = Object.keys(needs)
    .filter((job) => !JOBS.includes(job))
    .map((job) => `Unknown CI job: ${job}`);
  for (const job of JOBS) {
    const result = needs[job]?.result;
    let skip = false;
    if (job === "release_notes") skip = !notesOnly;
    // Labels and descriptions belong to pull requests; main takes what one accepted.
    else if (job === "test_growth_cases" || job === "test_growth")
      skip = eventName !== "pull_request";
    else if (notesOnly && REPLACED_BY_NOTES.includes(job)) skip = true;
    else skip = GATED[job]?.every((key) => gates[key] === "false") ?? false;
    // Every actual failure or cancellation blocks.
    if (result === "success" || (result === "skipped" && skip)) continue;
    errors.push(`${job}: ${result ?? "missing"}${result === "skipped" ? " without a reason" : ""}`);
  }
  return errors;
}

// Test lanes whose failures ci-quarantine.cjs may still accept, failed test by failed test.
// Setup, lint, build and static analysis always block.
const QUARANTINABLE = [
  "test",
  "test_web",
  "test_server",
  "overleaf_windows",
  "compute_native",
  "windows_packaging",
  "remote_server_packaging",
  "linux_packaging",
];

/** True when every failure is a plain test-lane `failure` that the quarantine may explain. */
function quarantineCandidate(needs, failures) {
  if (failures.length === 0) return false;
  const failed = failures.map((failure) => /^([a-z_]+): failure$/.exec(failure)?.[1]);
  return failed.every(
    (job) => job && QUARANTINABLE.includes(job) && needs[job]?.result === "failure",
  );
}

module.exports = { ADVISORY, GATED, JOBS, QUARANTINABLE, jobFailures, quarantineCandidate };
if (require.main === module) {
  const needs = JSON.parse(process.env.RESULTS);
  for (const [job, { result }] of Object.entries(needs)) console.log(`${job}: ${result}`);
  const failures = jobFailures(needs, process.env.GITHUB_EVENT_NAME);
  for (const failure of failures) console.error(failure);
  if (quarantineCandidate(needs, failures)) {
    // The next step reads each failed job and passes only if every failure is quarantined.
    console.log("Only test lanes failed; checking them against the flake quarantine.");
    require("node:fs").appendFileSync(process.env.GITHUB_OUTPUT, "quarantine=candidate\n");
  } else if (failures.length) process.exitCode = 1;
}
// SCIENT-FORK:END
