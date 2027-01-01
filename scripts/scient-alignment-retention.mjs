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
    if (
      ts.isImportDeclaration(node) ||
      (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) ||
      ts.isJSDoc(node)
    )
      return;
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
      if (
        node.kind === ts.SyntaxKind.CommaToken &&
        ["}", ")", "]"].includes(text[ts.skipTrivia(text, node.end)])
      )
        return;
      if (node.kind === ts.SyntaxKind.SemicolonToken || node.kind === ts.SyntaxKind.EndOfFileToken)
        return;
      const raw = ts.isJsxText(node)
        ? node.text.trim().replaceAll(/\s+/gu, " ")
        : node.getText(source);
      if (!raw) return;
      const token = (ts.isStringLiteral(node) ? JSON.stringify(node.text) : raw)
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
      const scope = key.slice(0, key.lastIndexOf("#"));
      shortened.set(scope, [...(shortened.get(scope) ?? []), key.slice(key.lastIndexOf("#") + 1)]);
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
    const key = digest([path, scope]);
    const pending = decisions[key];
    const unresolved = pending?.kind === "open" || pending?.kind === "tracked";
    if (!lost.length && !changed && !unresolved) continue;
    // Bind acknowledgements to the actual difference and nearby context. An unrelated
    // edit outside this span on both sides need not reopen a large function.
    let start = 0;
    let end = 0;
    const length = Math.min(tokens.length, owned.length);
    while (start < length && tokens[start].token === owned[start].token) start++;
    while (end < length - start && tokens.at(-1 - end).token === owned.at(-1 - end).token) end++;
    const span = (entries) =>
      names(entries.slice(Math.max(0, start - 3), entries.length - Math.max(0, end - 3)));
    const id = digest([path, scope, span(tokens), span(owned)]);
    const decision = decisions[id];
    if (["equivalent", "intentional"].includes(decision?.kind) && decision.reason?.trim()) continue;
    const sample = fresh.length ? fresh : lost.length ? lost : missing(owned, tokens);
    // A scope identifies where to look. Only this difference can be classified.
    const outstanding = unresolved ? pending : decision;
    const changedPending = unresolved && pending.id !== id;
    const reason = typeof outstanding?.reason === "string" ? outstanding.reason.trim() : "";
    findings.push({
      path,
      scope: scope.replaceAll(/\s+/gu, " "),
      key,
      id,
      ...(changedPending
        ? { status: "changed", previousReason: reason || pending.previousReason }
        : outstanding?.kind === "tracked" && reason
          ? { status: "tracked", reason }
          : unresolved || outstanding?.kind === "tracked"
            ? { status: "open", previousReason: outstanding.previousReason }
            : {}),
      priority: sensitive(path),
      shorterCall: shortened.get(scope)?.join(", "),
      kind: fresh.length
        ? "new"
        : changed && (!lost.length || !unchanged(tokens, prior))
          ? "shared edit"
          : "inherited",
      line: (fresh[0] ?? lost[0] ?? tokens[0]).line,
      sample: lost.length
        ? names(sample).slice(0, 8).join(" ").replaceAll(/\s+/gu, " ").slice(0, 130)
        : sample.length
          ? "Scient adds " +
            names(sample).slice(0, 6).join(" ").replaceAll(/\s+/gu, " ").slice(0, 105)
          : "token order differs",
    });
  }
  return findings;
}

export function retentionReport(cwd, { previous, base, target, head = "HEAD" }) {
  cwd = NodeChildProcess.execFileSync("git", ["rev-parse", "--show-toplevel"], {
    cwd,
    encoding: "utf8",
  }).trim();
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
  let decisions = {};
  if (trees[3].has(decisionsPath)) {
    try {
      decisions = JSON.parse(git("show", head + ":" + decisionsPath));
      if (!decisions || typeof decisions !== "object" || Array.isArray(decisions))
        throw new Error("expected a JSON object");
    } catch (error) {
      throw new Error(decisionsPath + ": " + error.message, { cause: error });
    }
  }
  const pendingPaths = new Set(
    Object.values(decisions)
      .filter((d) => d?.kind === "open" || d?.kind === "tracked")
      .map((d) => d.path),
  );
  for (const path of pendingPaths) if (path && !files.includes(path)) files.push(path);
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
  findings.sort(
    (a, b) =>
      Number(!!b.status) - Number(!!a.status) ||
      Number(b.kind === "new" && b.priority) - Number(a.kind === "new" && a.priority) ||
      Number(!!b.shorterCall) - Number(!!a.shorterCall) ||
      Number(b.priority) - Number(a.priority) ||
      Number(a.kind === "inherited") - Number(b.kind === "inherited"),
  );

  return { findings, decisions };
}

// Acknowledgements are exact. Outstanding work follows the scope until it agrees,
// including when that file drops out of the next official diff.
export function carryForward({ findings, decisions }) {
  const result = Object.fromEntries(
    Object.entries(decisions).filter(([, d]) => d?.kind !== "open" && d?.kind !== "tracked"),
  );
  for (const f of findings) {
    if (f.status || f.kind === "new" || f.shorterCall)
      result[f.key] = {
        kind: f.status === "tracked" ? "tracked" : "open",
        id: f.id,
        ...(f.previousReason ? { previousReason: f.previousReason } : {}),
        path: f.path,
        scope: f.scope,
        ...(f.reason ? { reason: f.reason } : {}),
      };
  }
  return result;
}
