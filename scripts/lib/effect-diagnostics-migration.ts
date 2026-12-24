// oxlint-disable effecttsgo/node-builtin-import -- reads the installed language service schema from disk once, outside any Effect runtime
// The text rewrites behind scripts/migrate-effect-diagnostics-comments.ts, kept free of
// workspace I/O so tests can run them on small sources.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
// The script needs comment positions, not types: the legacy compiler API gives both.
import ts from "typescript-legacy";

const ROOT = NodePath.join(import.meta.dirname, "../..");
const OLD_DIRECTIVE =
  /^\/\/\s*@effect-diagnostics(?<nextLine>-next-line)?(?<rules>(?:\s+[A-Za-z]+:off)+)(?<rest>.*)$/su;
const NEW_DIRECTIVE =
  /^\/\/\s*oxlint-disable(?<nextLine>-next-line)?\s+(?<rules>effecttsgo\/[a-z-]+(?:\s*,\s*effecttsgo\/[a-z-]+)*)(?:\s+--\s*(?<reason>.*))?$/su;
const DIRECTIVE_TEXT =
  /^\/[/*]\s*(?:(?:oxlint|eslint)-(?:disable|enable)|@ts-|@effect-diagnostics)/u;
const MISSING_REASON = "reason not recorded before the move to Oxlint";

// The rule names come from the installed Effect language service, so a renamed or removed
// rule is caught here instead of producing a directive Oxlint cannot match.
const kebab = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/gu, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/gu, "$1-$2")
    .toLowerCase();
const tsgoSchema = JSON.parse(
  NodeFS.readFileSync(
    NodePath.join(
      NodePath.dirname(
        NodeModule.createRequire(NodePath.join(ROOT, "package.json")).resolve(
          "@effect/tsgo/package.json",
        ),
      ),
      "schema.json",
    ),
    "utf8",
  ),
) as {
  definitions: {
    effectLanguageServicePluginDiagnosticSeverityDefinition: {
      properties: Record<string, unknown>;
    };
  };
};
const RULES = new Map(
  Object.keys(
    tsgoSchema.definitions.effectLanguageServicePluginDiagnosticSeverityDefinition.properties,
  ).map((name) => [name, `effecttsgo/${kebab(name)}`]),
);

interface Directive {
  readonly nextLine: boolean;
  readonly rules: ReadonlyArray<string>;
  readonly reason: string;
}

// Text the parser reads as content, never as comments: JSX text and literals. A JSX text
// child is scanned as trivia when it starts a leading or trailing comment range, so a literal
// `// ...` inside an element would otherwise look like a comment.
const isContent = (node: ts.Node) =>
  ts.isJsxText(node) ||
  ts.isStringLiteral(node) ||
  ts.isNoSubstitutionTemplateLiteral(node) ||
  ts.isTemplateHead(node) ||
  ts.isTemplateMiddle(node) ||
  ts.isTemplateTail(node) ||
  ts.isRegularExpressionLiteral(node);

// Every single-line comment in the file, found through the parse so text in strings, templates
// and JSX never matches.
export const lineComments = (path: string, text: string) => {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false, scriptKind(path));
  const seen = new Map<number, ts.CommentRange>();
  const content: Array<readonly [number, number]> = [];
  const collect = (ranges: ReadonlyArray<ts.CommentRange> | undefined) => {
    for (const range of ranges ?? []) seen.set(range.pos, range);
  };
  const visit = (node: ts.Node) => {
    if (isContent(node)) {
      content.push([ts.isJsxText(node) ? node.pos : node.getStart(source), node.end]);
    }
    collect(ts.getLeadingCommentRanges(text, node.pos));
    collect(ts.getTrailingCommentRanges(text, node.end));
    node.getChildren(source).forEach(visit);
  };
  visit(source);
  return [...seen.values()]
    .filter((range) => range.kind === ts.SyntaxKind.SingleLineCommentTrivia)
    .filter((range) => !content.some(([start, end]) => range.pos >= start && range.pos < end))
    .toSorted((a, b) => a.pos - b.pos);
};

function scriptKind(path: string) {
  if (path.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (path.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/u.test(path)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

const lineStart = (text: string, pos: number) => text.lastIndexOf("\n", pos - 1) + 1;
const lineEnd = (text: string, pos: number) => {
  const end = text.indexOf("\n", pos);
  return end === -1 ? text.length : end;
};
const lineOf = (text: string, pos: number) => text.slice(lineStart(text, pos), lineEnd(text, pos));

const parseDirective = (comment: string): Directive | undefined => {
  const groups = NEW_DIRECTIVE.exec(comment.trimEnd())?.groups;
  if (groups?.rules === undefined) return undefined;
  return {
    nextLine: groups.nextLine !== undefined,
    rules: groups.rules.split(",").map((rule) => rule.trim()),
    reason: (groups.reason ?? "").trim(),
  };
};

// T3's directives in its copy of the file, with the code line a next-line one covers.
const upstreamDirectives = (text: string | undefined) => {
  const found: Array<Directive & { readonly covers: string }> = [];
  const lines = text?.split("\n") ?? [];
  lines.forEach((line, index) => {
    const at = line.indexOf("//");
    const directive = at === -1 ? undefined : parseDirective(line.slice(at));
    if (directive) found.push({ ...directive, covers: (lines[index + 1] ?? "").trim() });
  });
  return found;
};

const render = (directive: Directive) =>
  `// oxlint-disable${directive.nextLine ? "-next-line" : ""} ${directive.rules.join(", ")}${
    directive.reason ? ` -- ${directive.reason}` : ""
  }`;

// A directive needs no reason when an ordinary comment sits directly above it, which
// t3code/require-suppression-reason accepts.
const explainedAbove = (text: string, pos: number) => {
  const start = lineStart(text, pos);
  if (text.slice(start, pos).trim() !== "" || start === 0) return false;
  const above = lineOf(text, start - 1).trim();
  return (
    above.startsWith("//") && !DIRECTIVE_TEXT.test(above) && above.replace(/^\/\/\s*/u, "") !== ""
  );
};

export interface Report {
  readonly path: string;
  readonly converted: number;
  readonly removed: number;
  readonly upstream: number;
  readonly marked: number;
  readonly unknown: ReadonlyArray<string>;
}

const removeComment = (text: string, pos: number, end: number) => {
  const start = lineStart(text, pos);
  if (text.slice(start, pos).trim() === "") {
    const stop = lineEnd(text, end);
    return text.slice(0, start) + text.slice(stop === text.length ? stop : stop + 1);
  }
  return text.slice(0, pos).trimEnd() + text.slice(end);
};

export const convert = (path: string, text: string, upstream: string | undefined) => {
  const t3 = upstreamDirectives(upstream);
  const edits: Array<{ pos: number; end: number; replacement: string | undefined }> = [];
  let converted = 0;
  let removed = 0;
  let fromUpstream = 0;
  let marked = 0;
  const unknown: Array<string> = [];
  for (const range of lineComments(path, text)) {
    const comment = text.slice(range.pos, range.end);
    if (!/^\/\/\s*@effect-diagnostics/u.test(comment)) continue;
    const match = OLD_DIRECTIVE.exec(comment.trimEnd());
    if (!match?.groups) {
      throw new Error(`${path}:${text.slice(0, range.pos).split("\n").length}: unsupported form`);
    }
    const nextLine = match.groups.nextLine !== undefined;
    const rules: Array<string> = [];
    for (const entry of (match.groups.rules ?? "").trim().split(/\s+/u)) {
      const name = entry.slice(0, -":off".length);
      const rule = RULES.get(name);
      // A name the language service does not know never suppressed anything.
      if (rule === undefined) unknown.push(name);
      else if (!rules.includes(rule)) rules.push(rule);
    }
    if (rules.length === 0) {
      edits.push({ pos: range.pos, end: range.end, replacement: undefined });
      removed += 1;
      continue;
    }
    const lineAfter = lineEnd(text, range.end);
    const covers = nextLine && lineAfter < text.length ? lineOf(text, lineAfter + 1).trim() : "";
    const counterpart = t3.find(
      (directive) =>
        directive.nextLine === nextLine &&
        directive.rules.length === rules.length &&
        directive.rules.every((rule) => rules.includes(rule)) &&
        (!nextLine || directive.covers === covers),
    );
    let directive: Directive;
    if (counterpart) {
      directive = counterpart;
      fromUpstream += 1;
    } else {
      const reason = (match.groups.rest ?? "").replace(/^\s*[-–—:]+\s*/u, "").trim();
      const needsMarker = reason === "" && !explainedAbove(text, range.pos);
      if (needsMarker) marked += 1;
      directive = { nextLine, rules, reason: needsMarker ? MISSING_REASON : reason };
    }
    edits.push({ pos: range.pos, end: range.end, replacement: render(directive) });
    converted += 1;
  }
  let output = text;
  for (const edit of edits.toReversed()) {
    output =
      edit.replacement === undefined
        ? removeComment(output, edit.pos, edit.end)
        : output.slice(0, edit.pos) + edit.replacement + output.slice(edit.end);
  }
  const report: Report = {
    path,
    converted,
    removed,
    upstream: fromUpstream,
    marked,
    unknown,
  };
  return { output, report };
};

// Removes the rules Oxlint reports as unused from the directive comment on one line (counted
// from 1, as Oxlint reports it), and the comment itself when none is left. Oxlint's spans also
// carry a UTF-8 byte offset, which is not a JavaScript string index once the file has
// non-ASCII text before the directive, so the line is what locates it.
export const pruneComment = (text: string, line: number, unused: ReadonlyArray<string> | "all") => {
  let start = 0;
  for (let current = 1; current < line; current += 1) {
    const next = text.indexOf("\n", start);
    if (next === -1) return undefined;
    start = next + 1;
  }
  const at = text.slice(start, lineEnd(text, start)).search(/\/\/\s*oxlint-disable/u);
  if (at === -1) return undefined;
  const commentStart = start + at;
  const end = lineEnd(text, commentStart);
  const directive = parseDirective(text.slice(commentStart, end));
  if (!directive) return undefined;
  const kept = unused === "all" ? [] : directive.rules.filter((rule) => !unused.includes(rule));
  if (kept.length === directive.rules.length) return undefined;
  if (kept.length === 0) return removeComment(text, commentStart, end);
  return text.slice(0, commentStart) + render({ ...directive, rules: kept }) + text.slice(end);
};
