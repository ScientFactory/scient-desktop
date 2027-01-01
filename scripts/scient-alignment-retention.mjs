// Advisory only. A moved or rewritten implementation can be equivalent.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeModule from "node:module";

// Planning and starting an alignment must still work before the first install.
const load = NodeModule.createRequire(import.meta.url);

const sensitive = (path) => /\/(orchestration-v2|provider|provider-core|project|mcp)\//u.test(path);
const digest = (parts) =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 20);

// Keep the enclosing variable for Effect.fn(...)(function* ...), callbacks and arrow functions.
// Descend into named functions separately so a repeated argument elsewhere can't hide a loss.
function scopes(path, text) {
  const ts = load("typescript-legacy");
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest);
  const result = new Map();
  const calls = new Map();
  function visit(node, scope) {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node) || ts.isJSDoc(node)) return;
    if (
      (ts.isVariableDeclaration(node) &&
        node.initializer &&
        (ts.isCallExpression(node.initializer) || ts.isFunctionLike(node.initializer))) ||
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isClassDeclaration(node)
    ) {
      if (node.name) scope = scope + "." + node.name.getText(source);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const key = scope + "#" + node.expression.text;
      const args = calls.get(key) ?? [];
      args.push(node.arguments.length);
      calls.set(key, args);
    }
    if (ts.isToken(node)) {
      if (node.kind === ts.SyntaxKind.SemicolonToken || node.kind === ts.SyntaxKind.EndOfFileToken)
        return;
      const token = (ts.isStringLiteral(node) ? JSON.stringify(node.text) : node.getText(source))
        .replaceAll(/\b(?:T3 Code|T3Code|Scient)\b/gu, "T3")
        .replaceAll(/\bscient_/gu, "t3_");
      let tokens = result.get(scope);
      if (!tokens) {
        tokens = [];
        result.set(scope, tokens);
      }
      tokens.push({
        token,
        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      });
      return;
    }
    for (const child of node.getChildren(source)) visit(child, scope);
  }
  visit(source, "module");
  return { result, calls };
}

function missing(upstream, owned) {
  const counts = new Map();
  for (const { token } of owned) counts.set(token, (counts.get(token) ?? 0) + 1);
  return upstream.filter(({ token }) => {
    const count = counts.get(token) ?? 0;
    counts.set(token, count - 1);
    return count <= 0 && /[\p{L}\d_$]|[!<>=&|+?-]/u.test(token);
  });
}

export function compareRetention(path, [previous, base, target, head], decisions = {}) {
  const docs = new Map();
  const [oldDoc, beforeDoc, up, ours] = [previous, base, target, head].map((text) => {
    if (!docs.has(text)) docs.set(text, scopes(path, text));
    return docs.get(text);
  });
  const [old, before, current, after] = [oldDoc.result, beforeDoc.result, up.result, ours.result];
  const shortened = new Map();
  for (const [key, counts] of up.calls) {
    const actual = ours.calls.get(key);
    if (actual && actual.length === counts.length && actual.some((count, i) => count < counts[i])) {
      const [scope, name] = key.split("#");
      shortened.set(scope, name);
    }
  }
  const findings = [];
  for (const [scope, tokens] of current) {
    const owned = after.get(scope) ?? [];
    const lost = missing(tokens, owned);
    const prior = old.get(scope) ?? [];
    const priorOwned = before.get(scope) ?? [];
    const names = (entries) => entries.map((x) => x.token);
    const unchanged = (a, b) => JSON.stringify(names(a)) === JSON.stringify(names(b));
    if (unchanged(tokens, owned)) continue;
    const fresh = missing(lost, missing(prior, priorOwned));
    // Also surface edits to shared code where the fork adds a guard or changes order.
    const changed =
      !unchanged(tokens, prior) || shortened.has(scope) || !unchanged(owned, priorOwned);
    if (!lost.length && !changed) continue;
    const id = digest([path, scope, names(tokens), names(owned)]);
    const decision = decisions[id];
    if (["equivalent", "intentional"].includes(decision?.kind) && decision.reason?.trim()) continue;
    const sample = fresh.length ? fresh : lost;
    findings.push({
      path,
      scope,
      id,
      priority: sensitive(path),
      shorterCall: shortened.get(scope),
      kind: fresh.length
        ? "new"
        : changed && (!lost.length || !unchanged(tokens, prior))
          ? "shared edit"
          : "inherited",
      line: (sample[0] ?? tokens[0]).line,
      sample: names(sample).slice(0, 8).join(" ").slice(0, 130),
    });
  }
  return findings;
}

export function retentionReport(cwd, { previous, base, target, head = "HEAD" }) {
  const git = (...args) =>
    NodeChildProcess.execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
  const paths = (a, b) =>
    new Set(
      git("diff", "--no-renames", "--name-only", "-z", a, b, "--", "apps", "packages")
        .split("\0")
        .filter(Boolean),
    );
  const incoming = paths(previous, target);
  const files = [...paths(target, head)].filter(
    (path) =>
      /\.[cm]?[jt]sx?$/u.test(path) &&
      !/(?:\.(?:test|spec|story|generated|d)\.|\/i18n\/|\/translations\/)/u.test(path) &&
      (incoming.has(path) || sensitive(path)),
  );
  const refs = [previous, base, target, head];
  const trees = refs.map(
    (ref) =>
      new Map(
        git("ls-tree", "-r", "-z", ref)
          .split("\0")
          .flatMap((entry) => {
            const tab = entry.indexOf("\t");
            return entry.startsWith("100")
              ? [[entry.slice(tab + 1), entry.slice(0, tab).split(" ")[2]]]
              : [];
          }),
      ),
  );
  const decisionsPath = "scripts/scient-alignment-decisions.json";
  const decisions = trees[3].has(decisionsPath)
    ? JSON.parse(git("show", head + ":" + decisionsPath))
    : {};
  const findings = [];
  for (const path of files) {
    if (!trees[2].has(path)) continue;
    const cache = new Map();
    const contents = trees.map((tree) => {
      const oid = tree.get(path);
      if (!oid) return "";
      if (!cache.has(oid)) cache.set(oid, git("cat-file", "blob", oid));
      return cache.get(oid);
    });
    findings.push(...compareRetention(path, contents, decisions));
  }
  return findings.sort(
    (a, b) =>
      Number(!!b.shorterCall) - Number(!!a.shorterCall) ||
      Number(b.priority) - Number(a.priority) ||
      Number(a.kind === "inherited") - Number(b.kind === "inherited"),
  );
}
