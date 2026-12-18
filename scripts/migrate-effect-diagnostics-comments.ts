#!/usr/bin/env node
// oxlint-disable effecttsgo/global-console -- a synchronous command-line rewrite of source files, outside any Effect runtime
// Rewrites Effect language-service suppressions into the Oxlint form T3 uses since
// pingdotgg/t3code#53486, where the Effect rules run as `effecttsgo/*` lint rules:
//
//   // @effect-diagnostics nodeBuiltinImport:off - reason
//   // oxlint-disable effecttsgo/node-builtin-import -- reason
//
//   // @effect-diagnostics-next-line globalDate:off
//   // oxlint-disable-next-line effecttsgo/global-date -- reason
//
// When T3's copy of the same file (at `integrationBase` in upstream-state.json) has the
// same directive, T3's line is used, so T3-owned files match upstream. A directive with no
// reason and no explaining comment above it gets a marker reason that says so.
//
// The prune pass then runs the Effect build of Oxlint over the workspace, removes
// `effecttsgo/*` entries it reports as unused, puts back T3's next-line suppressions that
// Scient's copies of T3 files dropped, adds the suites that already break
// `t3code/no-mock-soup-in-tests` to Scient's legacy allowlist and prints the remaining
// problems by rule. The result depends only on the tree and the T3 base, so rerunning on
// its own output changes nothing.
//
//   node scripts/migrate-effect-diagnostics-comments.ts            rewrite, then prune
//   node scripts/migrate-effect-diagnostics-comments.ts --no-prune rewrite only
//   node scripts/migrate-effect-diagnostics-comments.ts --check    exit 1 if a file would change
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { convert, pruneComment, type Report } from "./lib/effect-diagnostics-migration.ts";

const ROOT = NodePath.join(import.meta.dirname, "..");
const SOURCE_EXTENSIONS = /\.(?:[cm]?[jt]s|[jt]sx)$/u;
// Reference code is read-only; the lint plugin's rules and tests name the old syntax on purpose.
const SKIPPED_PATHS = [/^\.repos\//u, /^oxlint-plugin-t3code\/rules\//u];
const SCIENT_MOCK_SOUP_ALLOWLIST = NodePath.join(
  ROOT,
  "oxlint-plugin-t3code/scient-legacy-mock-soup-allowlist.json",
);
const UNUSED_DIRECTIVE =
  /^Unused (?:eslint|oxlint)-disable directive \(no problems were reported(?: from (?<rules>.*))?\)\.?$/u;

const args = new Set(process.argv.slice(2));
const checkOnly = args.has("--check");
const prune = !checkOnly && !args.has("--no-prune");

const git = (gitArgs: ReadonlyArray<string>, input?: string) =>
  NodeChildProcess.execFileSync("git", gitArgs, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 1024,
    ...(input === undefined ? {} : { input }),
  });

interface LintDiagnostic {
  readonly code?: string;
  readonly message: string;
  readonly filename: string;
  readonly labels?: ReadonlyArray<{
    readonly span: { readonly line: number };
  }>;
}

// One pass of the Effect build of Oxlint over the workspace, started from this checkout
// like scripts/lint-staged.ts.
const lintWorkspace = () => {
  const { NODE_PATH: _mainCheckoutPackages, ...env } = process.env;
  const lint = NodeChildProcess.spawnSync(
    process.execPath,
    [
      NodePath.join(ROOT, "node_modules/@effect/tsgo/dist/effect-tsgo.cjs"),
      "vp",
      "lint",
      "--format=json",
    ],
    { cwd: ROOT, env, encoding: "utf8", maxBuffer: 1024 * 1024 * 1024 },
  );
  const json = lint.stdout.slice(lint.stdout.indexOf("{"));
  return (JSON.parse(json) as { diagnostics: ReadonlyArray<LintDiagnostic> }).diagnostics;
};

// Removes `effecttsgo/*` entries Oxlint reports as unused; other directives are left alone.
const pruneUnused = (diagnostics: ReadonlyArray<LintDiagnostic>) => {
  const byFile = new Map<string, Array<{ line: number; unused: ReadonlyArray<string> | "all" }>>();
  for (const diagnostic of diagnostics) {
    const unused = UNUSED_DIRECTIVE.exec(diagnostic.message);
    const line = diagnostic.labels?.[0]?.span.line;
    if (!unused || line === undefined) continue;
    const named = unused.groups?.rules
      ?.split(",")
      .map((rule) => rule.trim().replace(/^['"`]|['"`]$/gu, ""));
    if (named !== undefined && !named.every((rule) => rule.startsWith("effecttsgo/"))) continue;
    const entries = byFile.get(diagnostic.filename) ?? [];
    entries.push({ line, unused: named ?? "all" });
    byFile.set(diagnostic.filename, entries);
  }
  let pruned = 0;
  for (const [file, entries] of byFile) {
    const path = NodePath.resolve(ROOT, file);
    let text = NodeFS.readFileSync(path, "utf8");
    for (const entry of entries.toSorted((a, b) => b.line - a.line)) {
      const next = pruneComment(text, entry.line, entry.unused);
      if (next === undefined) continue;
      text = next;
      pruned += 1;
    }
    NodeFS.writeFileSync(path, text);
  }
  return pruned;
};

// Scient's suites that already break t3code/no-mock-soup-in-tests join its legacy list, kept
// beside T3's own list so T3's file merges unchanged. Entries for deleted files drop out.
const allowlistMockSoup = (diagnostics: ReadonlyArray<LintDiagnostic>) => {
  const listed = JSON.parse(
    NodeFS.readFileSync(SCIENT_MOCK_SOUP_ALLOWLIST, "utf8"),
  ) as Array<string>;
  const flagged = diagnostics
    .filter((diagnostic) => diagnostic.code === "t3code(no-mock-soup-in-tests)")
    .map((diagnostic) => NodePath.relative(ROOT, NodePath.resolve(ROOT, diagnostic.filename)));
  const next = [...new Set([...listed, ...flagged])]
    .filter((path) => NodeFS.existsSync(NodePath.join(ROOT, path)))
    .toSorted();
  NodeFS.writeFileSync(SCIENT_MOCK_SOUP_ALLOWLIST, `${JSON.stringify(next, null, 2)}\n`);
  return next.length - listed.length;
};

const files = git(["grep", "-l", "-z", "--untracked", "-e", "@effect-diagnostics"])
  .split("\0")
  .filter((path) => path && SOURCE_EXTENSIONS.test(path))
  .filter((path) => !SKIPPED_PATHS.some((pattern) => pattern.test(path)))
  .toSorted();

const state = JSON.parse(
  NodeFS.readFileSync(NodePath.join(ROOT, "upstream-state.json"), "utf8"),
) as {
  integrationBase: string;
};
const base = state.integrationBase;
try {
  git(["cat-file", "-e", `${base}^{commit}`]);
} catch {
  throw new Error(
    `T3 base ${base} from upstream-state.json is missing; run \`git fetch upstream\`.`,
  );
}
// One `git cat-file` pass reads T3's copies; a file T3 does not have is left out.
const readUpstreamFiles = (paths: ReadonlyArray<string>) => {
  const found = new Map<string, string>();
  const batch = NodeChildProcess.execFileSync("git", ["cat-file", "--batch"], {
    cwd: ROOT,
    input: paths.map((path) => `${base}:${path}\n`).join(""),
    maxBuffer: 1024 * 1024 * 1024,
  });
  let cursor = 0;
  for (const path of paths) {
    const headerEnd = batch.indexOf(10, cursor);
    const header = batch.subarray(cursor, headerEnd).toString("utf8");
    cursor = headerEnd + 1;
    if (header.endsWith(" missing")) continue;
    const size = Number(header.split(" ")[2]);
    found.set(path, batch.subarray(cursor, cursor + size).toString("utf8"));
    cursor += size + 1;
  }
  return found;
};

// T3 suppresses some reports that Scient's copies of T3 files dropped while the rules were
// off. Where T3's copy has a next-line directive naming the rule over the same code line, the
// directive comes back with T3's reason.
const restoreUpstreamDirectives = (diagnostics: ReadonlyArray<LintDiagnostic>) => {
  const located = diagnostics.flatMap((diagnostic) => {
    const rule = /^(?<plugin>[\w-]+)\((?<name>[\w-]+)\)$/u.exec(diagnostic.code ?? "")?.groups;
    const line = diagnostic.labels?.[0]?.span.line;
    if (rule?.plugin === undefined || rule.name === undefined || line === undefined) return [];
    const file = NodePath.relative(ROOT, NodePath.resolve(ROOT, diagnostic.filename));
    return [{ diagnostic, file, line, rules: [`${rule.plugin}/${rule.name}`, rule.name] }];
  });
  const upstream = readUpstreamFiles([...new Set(located.map((entry) => entry.file))].toSorted());
  const restored = new Set<LintDiagnostic>();
  for (const [file, t3Text] of upstream) {
    const t3Lines = t3Text.split("\n");
    const lines = NodeFS.readFileSync(NodePath.join(ROOT, file), "utf8").split("\n");
    const inserts = new Map<number, string>();
    for (const entry of located.filter((candidate) => candidate.file === file)) {
      const code = lines[entry.line - 1]?.trim();
      const index = t3Lines.findIndex((t3Line, at) => {
        const groups =
          /^\s*\/\/\s*oxlint-disable-next-line\s+(?<rules>\S+(?:\s*,\s*\S+)*)\s+--\s/u.exec(
            t3Line,
          )?.groups;
        return (
          groups?.rules !== undefined &&
          t3Lines[at + 1]?.trim() === code &&
          groups.rules.split(",").some((rule) => entry.rules.includes(rule.trim()))
        );
      });
      if (index === -1 || code === undefined) continue;
      const indent = /^\s*/u.exec(lines[entry.line - 1] ?? "")?.[0] ?? "";
      inserts.set(entry.line, indent + (t3Lines[index] ?? "").trim());
      restored.add(entry.diagnostic);
    }
    for (const [line, directive] of [...inserts].toSorted((a, b) => b[0] - a[0])) {
      if (lines[line - 2]?.trim() !== directive.trim()) lines.splice(line - 1, 0, directive);
    }
    if (inserts.size > 0) NodeFS.writeFileSync(NodePath.join(ROOT, file), lines.join("\n"));
  }
  return restored;
};

const upstreamFiles = readUpstreamFiles(files);
const reports: Array<Report> = [];
const changed: Array<string> = [];
for (const path of files) {
  const text = NodeFS.readFileSync(NodePath.join(ROOT, path), "utf8");
  const { output, report } = convert(path, text, upstreamFiles.get(path));
  if (output === text) continue;
  reports.push(report);
  changed.push(path);
  if (!checkOnly) NodeFS.writeFileSync(NodePath.join(ROOT, path), output);
}

const sum = (key: "converted" | "removed" | "upstream" | "marked") =>
  reports.reduce((total, report) => total + report[key], 0);
const unknown = reports.flatMap((report) =>
  report.unknown.map((name) => `${report.path}: ${name}`),
);
console.log(
  `${checkOnly ? "Would rewrite" : "Rewrote"} ${changed.length} files: ${sum("converted")} directives converted (${sum(
    "upstream",
  )} with T3's line, ${sum("marked")} with the missing-reason marker), ${sum("removed")} removed.`,
);
for (const entry of unknown) console.log(`  dropped unknown rule ${entry}`);
if (prune) {
  console.log(`Pruned ${pruneUnused(lintWorkspace())} unused effecttsgo directives.`);
  const diagnostics = lintWorkspace();
  const restored = restoreUpstreamDirectives(diagnostics);
  console.log(`Restored ${restored.size} of T3's suppressions in T3 files.`);
  console.log(`Added ${allowlistMockSoup(diagnostics)} suites to the Scient mock-soup allowlist.`);
  // What is left for people to fix, by rule.
  const remaining = new Map<string, number>();
  for (const diagnostic of diagnostics) {
    if (restored.has(diagnostic) || diagnostic.code === "t3code(no-mock-soup-in-tests)") continue;
    const rule = diagnostic.code ?? diagnostic.message.replace(/ \(.*$/su, "");
    remaining.set(rule, (remaining.get(rule) ?? 0) + 1);
  }
  for (const [rule, count] of [...remaining].toSorted(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  )) {
    console.log(`  ${count}\t${rule}`);
  }
}
if (checkOnly && changed.length > 0) process.exitCode = 1;
