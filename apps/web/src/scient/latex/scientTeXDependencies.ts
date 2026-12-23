import {
  latexSourceArgument,
  latexSourceCommands,
  latexUncertainLiterals,
} from "./latexSourceSyntax";
import {
  visualDefinitionAt,
  visualDefinitionReading,
  type LatexVisualDocument,
} from "./latexVisualDocument";
import { projectSelectionRange, type VisualProjectSource } from "./latexProjectRanges";
import type { LatexSourceEdit } from "./latexSourceEditPlan";

type Block = { readonly id: string; readonly block: LatexVisualDocument["blocks"][number] };
export type DependencyQuery =
  | { kind: "definition"; at: number }
  | { kind: "name"; name: string }
  | { kind: "label"; key: string }
  | { kind: "file"; path: string; occurrence?: number };
type Edge = {
  offset: number;
  readonly kind: "macro" | "unresolved" | "ref" | "label";
  readonly name: string;
  readonly via: readonly string[];
  // Index into this reading's declarations only. Never a live object ID.
  readonly site?: number;
};
type Row = {
  readonly path: string;
  readonly occurrence?: number;
  readonly edges: Edge[];
};
type Site = { index: number; offset: number; length: number; name: string };
type Selection = { revision: string; kind: "known"; blocks: string[] };
export const wide = (revision: string, reason: string) => ({
  revision,
  kind: "wide" as const,
  reason,
});
type Impact = (Selection | ReturnType<typeof wide>) & {
  scanned: number;
  previous?: Selection | ReturnType<typeof wide>;
};
const effects =
  /^(?:.*(?:ref|cite|counter|label).*|if.*|else|fi|begin|end|input|include|global|csname|expandafter|catcode|let|[gex]?def|newcommand|renewcommand|providecommand|(?:sub)*section|chapter|caption|item|numberwithin|tag|the(?:page|equation|figure|section|table|chapter|subsection|footnote|theorem)|number|alph|arabic|roman|value|write|read|includeonly|endinput|directlua|scantokens|globaldefs|bibliography|bibitem|appendix|.*commandcopy)$/iu;

// One revision at a time. Store relative use coordinates and the containing
// block of each site, never a chain of previous documents or parser records.
export class LiveDependencies {
  private rows = new Map<string, Row>();
  private reverse = new Map<string, Set<string>>();
  private labels = new Map<string, string>();
  private sites: Site[] = [];
  private repeated = new Set<string>();
  private exports = new Set<string>();
  private reason: string | undefined;
  private count = 0;
  private definingBlocks = new Set<number>();
  constructor(private revision: string) {}

  status() {
    return {
      revision: this.revision,
      reason: this.reason,
      blocks: this.rows.size,
      edges: this.count,
      sites: this.sites.length,
    };
  }
  private link(key: string, id: string) {
    let bucket = this.reverse.get(key);
    if (!bucket) this.reverse.set(key, (bucket = new Set()));
    bucket.add(id);
  }

  // Cold discovery is separate from install. It reads lexer facts, never
  // Entry.objects, and covers unopened blocks. Any unsupported effect
  // invalidates the precision claim for the whole reading.
  discover(doc: LatexVisualDocument, project: VisualProjectSource, entries: readonly Block[]) {
    const fail = (reason: string) => {
      this.reason = reason;
    };
    const model = project.document;
    if (model.spans.length * Math.max(1, entries.length) > 2_000_000) return fail("span budget");
    if (
      model.incomplete ||
      model.errors.length ||
      model.missing.length ||
      model.changesIncludes ||
      model.paths.some((path) => !project.files.has(path) || project.files.get(path)?.truncated)
    )
      return fail("incomplete project");
    if (project.editorSnapshot.setupSource !== doc.source) return fail("external setup");
    const reading = visualDefinitionReading(doc);
    if (!reading || latexUncertainLiterals(doc.source).length) return fail("unknown syntax");
    const { names, bodyFrom } = reading;
    if (names.sites.length > 1024) return fail("definition budget");
    // Assembly marks a normal document terminator as unsettled too.
    if (
      model.unsettled &&
      (!bodyFrom || !/^\\end\s*\{document\}$/u.test(doc.source.slice(bodyFrom + names.body.length)))
    )
      return fail("uncertain end");
    if (!bodyFrom && names.sites.length) return fail("fragment declarations");
    const lookup = new Map<(typeof names.sites)[number], number>();
    let cursor = 0;
    for (const s of names.sites) {
      if (
        !s.target ||
        !("name" in s.target) ||
        !s.stored ||
        s.global ||
        s.where === "stored" ||
        !["def", "newcommand", "renewcommand"].includes(s.form) ||
        (s.where === "local" && s.form !== "def")
      )
        return fail("unsupported declaration");
      const at = s.at + (s.segment ? bodyFrom : 0);
      if (doc.source.slice(at, at + s.form.length + 1) !== "\\" + s.form)
        return fail("unmapped declaration");
      while (cursor < entries.length && entries[cursor]!.block.to <= at) cursor++;
      const b = entries[cursor]?.block;
      if (s.segment && (!b || b.from > at || b.to < at + s.end - s.at))
        return fail("unmapped declaration");
      const index = s.segment ? cursor : -1;
      const origin = projectSelectionRange(project, this.revision, {
        from: at,
        to: at + s.end - s.at,
      });
      if (!origin) return fail("unmapped declaration");
      this.exports.add(origin.physical.path);
      this.definingBlocks.add(index);
      lookup.set(s, this.sites.length);
      this.sites.push({
        index,
        offset: at - (index < 0 ? 0 : b!.from),
        length: s.end - s.at,
        name: s.target.name,
      });
    }
    const seen = new Map<string, number>();
    for (const span of model.spans) {
      if (!span.path) continue;
      const earlier = seen.get(span.path);
      if (earlier !== undefined && earlier !== span.occurrence) this.repeated.add(span.path);
      seen.set(span.path, span.occurrence);
    }
    for (const { id, block } of entries) {
      const hit = projectSelectionRange(project, this.revision, { from: block.from, to: block.to });
      if (!hit) return fail("unmapped block");
      const { path, occurrence } = hit.physical;
      this.rows.set(id, { path, ...(occurrence === undefined ? {} : { occurrence }), edges: [] });
      this.link("file:" + path, id);
    }

    const calls = new Map<number, ReturnType<typeof latexSourceCommands>>();
    // Bound expansion separately from the number of source uses. In
    // particular a short chain of doubling macros can explode on open.
    let budget = doc.source.length <= 12000 ? 2048 : 100000;
    cursor = 0;
    let declaration = 0;
    for (const command of latexSourceCommands(doc.source)) {
      const { from, to, name } = command;
      while (declaration < this.sites.length) {
        const site = this.sites[declaration]!;
        if (this.start(site, entries) + site.length > from) break;
        declaration++;
      }
      if (declaration < this.sites.length && this.start(this.sites[declaration]!, entries) <= from)
        continue;
      if (from < bodyFrom) {
        if (name !== "documentclass" && name !== "begin" && name !== "usepackage")
          return fail("preamble effect");
        continue;
      }
      if (from >= bodyFrom + names.body.length) break;
      if (!/^[a-zA-Z@]+$/u.test(name)) continue;
      while (cursor < entries.length && entries[cursor]!.block.to <= from) cursor++;
      const entry = entries[cursor];
      if (!entry || entry.block.from > from) return fail("unmapped use");
      const row = this.rows.get(entry.id)!;
      const offset = from - entry.block.from;
      if (name === "label" || name === "ref" || name === "eqref") {
        const arg = latexSourceArgument(doc.source, to);
        if (
          !arg ||
          !/^[\w:.+-]+$/u.test(arg.value) ||
          arg.end > entry.block.to ||
          visualDefinitionAt(doc, from, name)?.kind !== "builtin"
        )
          return fail("dynamic reference");
        this.link("name:" + name, entry.id);
        const key = arg.value;
        if (name === "label") {
          if (this.labels.has(key)) return fail("duplicate label");
          this.labels.set(key, entry.id);
          this.exports.add(row.path);
        } else this.link("label:" + key, entry.id);
        row.edges.push({ kind: name === "label" ? "label" : "ref", name: key, offset, via: [] });
        this.count++;
        continue;
      }
      // A stored body is expanded in the caller's scope. Two calls of
      // the same wrapper can therefore point to different inner sites.
      const visit = (word: string, via: string[]): string | undefined => {
        // The accepted-patch guard inspects 256 preceding code units.
        // A longer control word could otherwise change inside a plain edit.
        if (word.length >= 256) return "control word budget";
        if (--budget < 0 || via.length > 32) return "expansion budget";
        if (via.includes(word)) return "cycle";
        if (effects.test(word)) return "unmodeled effect";
        const meaning = visualDefinitionAt(doc, from, word);
        if (!meaning || meaning.kind === "unknown") return "unknown binding";
        const binding = names.siteAt(word, from - bodyFrom);
        this.link("name:" + word, entry.id);
        this.count++;
        if (!binding && meaning.kind === "builtin") {
          row.edges.push({ kind: "unresolved", name: word, offset, via });
          return;
        }
        const site = binding && lookup.get(binding);
        if (site === undefined || meaning.kind !== "defined" || !meaning.definition)
          return "unsupported binding";
        row.edges.push({ kind: "macro", name: word, offset, via, site });
        this.link("site:" + site, entry.id);
        let nested = calls.get(site);
        if (!nested) {
          nested = latexSourceCommands(meaning.definition.body);
          calls.set(site, nested);
        }
        for (const use of nested) {
          if (!/^[a-zA-Z@]+$/u.test(use.name)) continue;
          const reason = visit(use.name, [...via, word]);
          if (reason) return reason;
        }
      };
      const reason = visit(name, []);
      if (reason) return fail(reason);
    }
  }

  private start(site: Site, entries: readonly Block[]) {
    return site.offset + (site.index < 0 ? 0 : entries[site.index]!.block.from);
  }
  forward(id: string, entries: readonly Block[]) {
    const row = this.rows.get(id);
    if (this.reason || !row) return wide(this.revision, this.reason ?? "unknown block");
    return {
      kind: "known" as const,
      revision: this.revision,
      path: row.path,
      occurrence: row.occurrence,
      edges: row.edges.map(({ site, ...edge }) => ({
        ...edge,
        via: [...edge.via],
        ...(edge.kind === "ref" ? { labelBlock: this.labels.get(edge.name) ?? null } : {}),
        ...(site === undefined ? {} : { definition: this.start(this.sites[site]!, entries) }),
      })),
    };
  }
  affected(query: DependencyQuery, entries: readonly Block[]): Selection | ReturnType<typeof wide> {
    if (this.reason) return wide(this.revision, this.reason);
    let key: string;
    switch (query.kind) {
      case "definition": {
        let lo = 0,
          hi = this.sites.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (this.start(this.sites[mid]!, entries) <= query.at) lo = mid + 1;
          else hi = mid;
        }
        const index = lo - 1,
          site = this.sites[index];
        if (
          !Number.isSafeInteger(query.at) ||
          !site ||
          query.at >= this.start(site, entries) + site.length
        )
          return wide(this.revision, "unknown definition");
        key = "site:" + index;
        break;
      }
      case "name":
        if (!/^[a-zA-Z@]+$/u.test(query.name)) return wide(this.revision, "unsupported name");
        key = "name:" + query.name;
        break;
      case "label":
        key = "label:" + query.key;
        break;
      case "file":
        if (query.occurrence === undefined && this.repeated.has(query.path))
          return wide(this.revision, "repeated file");
        if (this.exports.has(query.path)) return wide(this.revision, "file exports bindings");
        key = "file:" + query.path;
        if (!this.reverse.has(key)) return wide(this.revision, "unknown file");
        break;
    }
    let blocks = Array.from(this.reverse.get(key) ?? []);
    if (query.kind === "file" && query.occurrence !== undefined) {
      blocks = blocks.filter((id) => this.rows.get(id)?.occurrence === query.occurrence);
      if (!blocks.length) return wide(this.revision, "unknown occurrence");
    }
    return { kind: "known", revision: this.revision, blocks };
  }

  // Carry edges only across a proven literal edit in one surviving block.
  // No commands, scopes, labels or declarations may be added or removed.
  advance(
    base: string,
    next: string,
    entries: readonly Block[],
    edit: LatexSourceEdit | undefined,
    change: { start: number; end: number; delta: number } | null,
    position: number,
    resetReason?: string,
  ): Impact {
    if (base !== this.revision) return { ...wide(next, "stale graph"), scanned: 0 };
    if (this.reason && change) {
      this.revision = next;
      return { ...wide(next, this.reason), scanned: 0 };
    }
    const old = entries[position];
    if (!this.reason && change && old) {
      const { start, end, delta } = change;
      const { id, block } = old,
        row = this.rows.get(id);
      const prose = /^[a-zA-Z0-9 .,!?]*$/u;
      const replacement =
        edit?.patches[0]?.replacement ?? edit?.physical?.[0]?.patches[0]?.replacement;
      if (
        row &&
        replacement !== undefined &&
        prose.test(replacement) &&
        prose.test(block.source.slice(start - block.from, end - block.from)) &&
        !this.definingBlocks.has(position)
      ) {
        const at = end - block.from;
        if (delta) for (const edge of row.edges) if (edge.offset >= at) edge.offset += delta;
        this.revision = next;
        return { kind: "known", revision: next, blocks: [id], scanned: 1 };
      }
    }
    const patch = edit?.patches.length === 1 ? edit.patches[0] : undefined;
    const previous =
      patch &&
      patch.expected !== undefined &&
      edit?.source.slice(patch.start, patch.end) === patch.expected &&
      !this.reason
        ? this.affected({ kind: "definition", at: patch.start }, entries)
        : undefined;
    return {
      ...wide(
        next,
        this.reason ??
          resetReason ??
          (!edit ? "unproven revision" : "binding or structure changed"),
      ),
      scanned: 0,
      ...(previous?.kind === "known" ? { previous } : {}),
    };
  }
}
