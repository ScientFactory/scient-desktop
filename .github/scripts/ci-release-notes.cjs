const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const { comparisonBase } = require("./ci-comparison-base.cjs");

const CATALOG = "apps/web/src/scient/releaseNotes/catalog.ts";

// Only the exported array may change. Accept the catalog's JSON strings, bare field
// names and trailing commas. Never import or evaluate PR code in the sparse checkout.
function literalCatalogPrefix(source) {
  const marker = "export const SCIENT_RELEASE_NOTES = ";
  const suffix = " as const satisfies readonly ScientReleaseNote[];\n";
  const start = source.indexOf(marker);
  if (start < 0 || !source.endsWith(suffix)) return null;
  const prefix = source.slice(0, start + marker.length);
  const body = source.slice(prefix.length, -suffix.length);
  const token = /"(?:[^"\\\r\n]|\\.)*"|[a-zA-Z]+(?=\s*:)|(,)(?=\s*[\]}])|[\s{}[\],:]/y;
  let json = "";
  for (let i = 0; i < body.length; i = token.lastIndex) {
    const match = token.exec(body);
    if (!match) return null;
    const [part, trailingComma] = match;
    if (trailingComma) continue;
    json += /^[a-zA-Z]/.test(part) ? JSON.stringify(part) : part;
  }
  const entries = JSON.parse(json);
  return Array.isArray(entries) && entries.length > 0 ? prefix : null;
}

function notesOnly({ eventName, event, head, cwd = process.cwd() }) {
  if (!/^[a-f0-9]{40}$/.test(head)) return false;
  if (eventName !== "pull_request" && eventName !== "merge_group") return false;
  try {
    const git = (...args) =>
      execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        timeout: 30_000,
        stdio: ["ignore", "pipe", "ignore"],
      });
    // A stale event base is insufficient if this isn't GitHub's merge of the PR head.
    let parents = null;
    if (eventName === "pull_request") {
      if (event.pull_request?.base?.ref !== "main") return false;
      parents = git("rev-list", "--parents", "-n", "1", head, "--").trim().split(" ").slice(1);
      if (parents.length !== 2 || parents[1] !== event.pull_request?.head?.sha) return false;
    } else if (
      event.merge_group?.base_ref !== "refs/heads/main" ||
      event.merge_group.head_sha !== head ||
      !event.merge_group.base_sha
    )
      return false;
    const base = comparisonBase(event, parents);
    if (!/^[a-f0-9]{40}$/.test(base)) return false;
    const diff = git("diff", "--raw", "--no-renames", "-z", base, head, "--").split("\0");
    if (diff.length !== 3 || diff[1] !== CATALOG || !/^:100644 100644 \w+ \w+ M$/.test(diff[0]))
      return false;
    // HEADGREEN can land earlier entries on this run's result. A catalog-only
    // diff against a temporary queue commit says nothing about those entries.
    if (eventName === "merge_group")
      git("merge-base", "--is-ancestor", base, "refs/remotes/origin/main");
    const before = literalCatalogPrefix(git("show", base + ":" + CATALOG));
    return before !== null && before === literalCatalogPrefix(git("show", head + ":" + CATALOG));
  } catch {
    return false;
  }
}

module.exports = { CATALOG, notesOnly };
if (require.main === module) {
  const selected = notesOnly({
    eventName: process.env.GITHUB_EVENT_NAME,
    event: JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")),
    head: process.env.GITHUB_SHA,
  });
  fs.appendFileSync(process.env.GITHUB_OUTPUT, "notes_only=" + selected + "\n");
}
