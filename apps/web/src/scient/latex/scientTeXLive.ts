import {
  closingBrace,
  visualDefinitionAt,
  displayMathBodyRange,
  latexVisualInlineSourceMapper,
  type LatexVisualDocument,
  type LatexVisualSourceBlock,
} from "./latexVisualDocument";
import type { LatexEditorSourceSnapshot, LatexSourceEdit } from "./latexSourceEditPlan";
import {
  assembledRangeSpan,
  mapVisualProjectRange,
  projectSelectionRange,
  type VisualProjectSource,
} from "./latexProjectRanges";
import { traceLive } from "./scientTeXSchedule";
import { LiveDependencies, wide, type DependencyQuery } from "./scientTeXDependencies";
import { latexSourceArgument, latexSourceCommands } from "./latexSourceSyntax";

const environments = new Map<string, string>(
  [
    ["align aligned alignedat alignat gather split eqnarray", "alignment"],
    ["matrix bmatrix pmatrix vmatrix Vmatrix Bmatrix smallmatrix", "matrix"],
    ["cases dcases", "cases"],
    ["table longtable tabular tabularx", "table"],
    ["proof", "proof"],
    ["theorem thm lemma corollary claim proposition conjecture", "statement"],
    ["figure subfigure", "figure"],
    ["tikzpicture picture", "drawing"],
    ["verbatim Verbatim lstlisting minted", "verbatim"],
  ].flatMap(([names, role]) => names!.split(" ").map((name) => [name, role!] as const)),
);

// Semantic regions describe the existing node views. They grant no write
// permission. Unmatched environments stay in the original source fallback.
export function scientificParts(source: string): LivePart[] {
  if (
    !source.includes("\\begin") &&
    !source.includes("\\caption") &&
    !source.includes("\\subcaption")
  )
    return [];
  const result: LivePart[] = [];
  const stack: { name: string; from: number; key: string }[] = [];
  for (const { name, from, to } of latexSourceCommands(source)) {
    if (name === "caption" || name === "subcaption") {
      const option = latexSourceArgument(source, to, "[", "]");
      const arg = latexSourceArgument(source, option?.end ?? to);
      if (arg)
        result.push({
          key: "caption" + result.length,
          role: "caption",
          from: arg.from,
          to: arg.to,
          access: "source",
        });
      continue;
    }
    if (name !== "begin" && name !== "end") continue;
    const arg = latexSourceArgument(source, to);
    if (!arg) continue;
    const env = arg.value.replace(/\*$/u, "");
    // The lexer skips the entire literal body and its closing command.
    if (name === "begin" && environments.get(env) === "verbatim") {
      const closing = "\\end{" + arg.value + "}";
      const end = source.indexOf(closing, arg.end);
      if (end < 0) return [];
      result.push({
        role: "verbatim",
        from,
        to: end + closing.length,
        key: "literal" + result.length,
        access: "source",
      });
      continue;
    }
    if (name === "begin") {
      stack.push({ name: arg.value, from, key: env + "-" + stack.length + "-" + result.length });
      continue;
    }
    const open = stack.pop();
    if (!open || open.name !== arg.value) return [];
    const role = environments.get(env);
    if (role)
      result.push({
        key: open.key,
        role: role as Role,
        from: open.from,
        to: arg.end,
        access: "source",
      });
  }
  return stack.length ? [] : result;
}
type Role =
  | "alignment"
  | "matrix"
  | "cases"
  | "table"
  | "statement"
  | "proof"
  | "figure"
  | "drawing"
  | "verbatim"
  | "caption"
  | "text"
  | "paragraph"
  | "inline"
  | "display"
  | "fraction"
  | "numerator"
  | "denominator";
export interface LivePart {
  readonly role: Role;
  readonly key: string;
  // Relative UTF-16 offsets never change just because an earlier block grows.
  readonly from: number;
  readonly to: number;
  readonly access: "container" | "field" | "text" | "source";
}

export function partsOf(block: LatexVisualSourceBlock): readonly LivePart[] {
  const parts = scientificParts(block.source);
  if (block.editable && !block.node.attrs?.lockedSource && block.node.type !== "latexRawBlock") {
    for (const [i, p] of parts.entries())
      if (p.role !== "caption" && p.role !== "drawing" && p.role !== "verbatim")
        parts[i] = { ...p, access: "container" };
  }
  const node = block.sourceNode ?? block.node;
  const source = block.source;
  if (!block.editable || node.attrs?.lockedSource) return parts;
  const fractions = (from: number, to: number, key: string, depth: number) => {
    if (depth > 32) return;
    let index = 0;
    for (let i = from; i < to; i++) {
      if (source[i] === "%") {
        const end = source.indexOf("\n", i);
        if (end < 0) return;
        i = end;
        continue;
      }
      if (source[i] !== "\\") continue;
      const command = /^\\(?:d|t)?frac[ \t]*\{/u.exec(source.slice(i, i + 64));
      if (!command) {
        i++;
        continue;
      }
      const start = i + command[0].length;
      const middle = closingBrace(source, start - 1);
      if (middle === null || middle >= to) return;
      let brace = middle + 1;
      while (brace < to && (source[brace] === " " || source[brace] === "\t")) brace++;
      if (source[brace] !== "{") continue;
      const end = closingBrace(source, brace);
      if (end === null || end >= to) return;
      const id = key + "/frac" + index++;
      parts.push({ role: "fraction", key: id, from: i, to: end + 1, access: "container" });
      for (const [role, left, right] of [
        ["numerator", start, middle],
        ["denominator", brace + 1, end],
      ] as const) {
        const child = id + "/" + role;
        parts.push({ role, key: child, from: left, to: right, access: "field" });
        fractions(left, right, child, depth + 1);
      }
      i = end;
    }
  };
  const math = (
    role: "inline" | "display",
    from: number,
    to: number,
    key: string,
    tex: unknown,
  ) => {
    if (source.slice(from, to) !== tex) return;
    parts.push({ role, key, from, to, access: "field" });
    fractions(from, to, key, 0);
  };
  if (node.type === "latexDisplayMath") {
    const range = displayMathBodyRange(source);
    if (range) math("display", range.from, range.to, "display", node.attrs?.tex);
  } else if (node.type === "paragraph") {
    parts.push({
      role: "paragraph",
      key: "paragraph",
      from: 0,
      to: source.length,
      access:
        node.content?.every((n) => n.type === "text" && !n.marks?.length) &&
        node.content.map((n) => n.text).join("") === source
          ? "text"
          : "container",
    });
    if (parts.at(-1)?.access === "text") {
      if (source)
        parts.push({ key: "text", role: "text", from: 0, to: source.length, access: "text" });
      return parts;
    }
    const rangeOf = latexVisualInlineSourceMapper({ ...block, node });
    if (!rangeOf) return parts;
    let offset = 0,
      index = 0;
    for (const item of node.content ?? []) {
      if (item.type === "latexInlineMath" && !item.attrs?.lockedSource) {
        const range = rangeOf(offset, offset + 1);
        const width = item.attrs?.wrapper === "paren" ? 2 : 1;
        if (range)
          math(
            "inline",
            range.from - block.from + width,
            range.to - block.from - width,
            "inline" + index++,
            item.attrs?.tex,
          );
      }
      if (item.type === "text" && item.text && !item.marks?.length) {
        const range = rangeOf(offset, offset + item.text.length);
        if (range && source.slice(range.from - block.from, range.to - block.from) === item.text)
          parts.push({
            key: "text" + parts.length,
            role: "text",
            from: range.from - block.from,
            to: range.to - block.from,
            access: "text",
          });
      }
      offset += item.type === "text" ? (item.text?.length ?? 0) : 1;
    }
  }
  return parts;
}

export function liveOrigin(
  project: VisualProjectSource,
  snapshot: LatexEditorSourceSnapshot,
  block: LatexVisualSourceBlock,
  part: LivePart,
  unique = false,
) {
  const from = block.from + part.from,
    to = block.from + part.to;
  if (
    project.editorSnapshot.id !== snapshot.id ||
    project.document.source !== snapshot.source ||
    part.from < 0 ||
    part.to > block.source.length ||
    snapshot.source.slice(block.from, block.to) !== block.source
  )
    return null;
  const hit = unique
    ? mapVisualProjectRange(project, { snapshotId: snapshot.id, assembled: { from, to } })
    : projectSelectionRange(project, snapshot.id, { from, to });
  if (!hit) return null;
  const { owner } = hit.physical;
  return {
    ...hit,
    access: owner ? part.access : "source",
  };
}

// Invalidation evidence only. Unknown scopes and computed paths keep the
// existing project scanner in charge of resolution.
const bindingCommand =
  /^(?:[egx]?def|let|(?:re)?newcommand|providecommand|input|include|includegraphics|bibliography|addbibresource|begin|end|label|(?:addto|set|step|refstep)counter|usepackage|documentclass|(?:eq|auto|page)?ref|cite[a-z]*|bibitem)$/u;
export function dependencies(source: string) {
  return latexSourceCommands(source).flatMap(({ name, to, depth }) => {
    if (!bindingCommand.test(name)) return [];
    const opt = latexSourceArgument(source, to, "[", "]");
    const arg = latexSourceArgument(source, opt?.end ?? to);
    return [{ name, depth, argument: arg?.value ?? null }];
  });
}

// IDs are opaque within a running renderer. Index revisions bind these IDs
// to occurrences. Parser keys and absolute ranges are only current addresses.
let sequence = 0;
const allocate = (role: Role | "block") => "live-" + ++sequence + "/" + role;
interface LiveObject {
  readonly id: string;
  readonly part: LivePart;
}
class Entry {
  constructor(
    readonly block: LatexVisualSourceBlock,
    readonly id = allocate("block"),
    private cached?: readonly LiveObject[],
  ) {}
  get materialized() {
    return !!this.cached;
  }
  get deferred() {
    return !this.cached;
  }
  get objects() {
    return (this.cached ??= partsOf(this.block).map((part) => ({ id: allocate(part.role), part })));
  }
  get parts() {
    return this.objects.map((o) => o.part);
  }
  shifted(block: LatexVisualSourceBlock) {
    return block === this.block ? this : new Entry(block, this.id, this.cached);
  }
  visitIds(visit: (id: string) => void) {
    visit(this.id);
    this.cached?.forEach((o) => visit(o.id));
  }
}

// Only a committed edit between these exact source versions supplies lineage.
// History uses physical offsets. Even an ordinary root can have an
// unassembled tail after the document end. Require a unique inverse.
function transition(
  before: VisualProjectSource,
  after: VisualProjectSource,
  edit: LatexSourceEdit,
) {
  const source = before.document.source,
    next = after.document.source;
  if (
    edit.source !== source ||
    edit.root ||
    before.document.incomplete ||
    after.document.incomplete ||
    before.document.changesIncludes ||
    after.document.changesIncludes ||
    before.document.missing.length ||
    after.document.missing.length ||
    before.document.errors.length ||
    after.document.errors.length ||
    before.document.spans.length !== after.document.spans.length ||
    before.document.spans.some((s, i) => {
      const n = after.document.spans[i]!;
      return s.path !== n.path || s.occurrence !== n.occurrence;
    })
  )
    return null;
  let patches = edit.patches;
  if (edit.physical?.length) {
    const file = edit.physical[0]!;
    const prior = before.files.get(file.path);
    if (
      patches.length ||
      edit.physical.length !== 1 ||
      file.patches.length !== 1 ||
      !prior ||
      prior.contents !== file.source ||
      prior.owner?.documentId !== file.documentId
    )
      return null;
    const p = file.patches[0]!;
    // Require both neighbours for an empty range. Never pick a side at
    // a synthetic seam, document boundary or repeated inclusion.
    const inset = p.start === p.end ? 1 : 0;
    const hit = mapVisualProjectRange(before, {
      snapshotId: before.editorSnapshot.id,
      physical: {
        path: file.path,
        owner: prior.owner,
        revision: prior.revision,
        from: p.start - inset,
        to: p.end + inset,
      },
    });
    if (
      !hit ||
      prior.contents.slice(p.start, p.end) !== p.expected ||
      after.files.get(file.path)?.contents !==
        prior.contents.slice(0, p.start) + p.replacement + prior.contents.slice(p.end)
    )
      return null;
    patches = [{ ...p, start: hit.assembled.from + inset, end: hit.assembled.to - inset }];
  }
  if (patches.length !== 1) return null;
  const { start, end, replacement, expected } = patches[0]!;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    end > source.length ||
    source.slice(start, end) !== expected ||
    next.length !== source.length + replacement.length - (end - start) ||
    next.slice(start, start + replacement.length) !== replacement ||
    source.slice(0, start) !== next.slice(0, start) ||
    source.slice(end) !== next.slice(start + replacement.length)
  )
    return null;
  // Do not transport an interpretation through edits to control words,
  // definitions, groups or include directives. Permit simple literal fractions.
  const safe = (s: string) =>
    !/[\\{}%#&]/u.test(s.replace(/\\[dt]?frac\{[\w +.-]*\}\{[\w +.-]*\}/gu, ""));
  if (
    !safe(expected) ||
    !safe(replacement) ||
    /\\[a-zA-Z@]*$/u.test(source.slice(Math.max(0, start - 256), start)) ||
    before.document.paths.some((path) => {
      const a = before.files.get(path),
        b = after.files.get(path);
      return !a || !b || a.truncated || b.truncated || a.owner?.documentId !== b.owner?.documentId;
    })
  )
    return null;
  return { start, end, delta: next.length - source.length };
}

type Change = NonNullable<ReturnType<typeof transition>>;
function partKey(part: LivePart, from: number, to: number) {
  return [part.role, part.access, from, to].join(":");
}

// Map only issued IDs. Insertion affinity is right at a start, left at an end.
// An edited field can instead grow at either edge if that is its exact new span.
function candidates(previous: Entry[], change: Change) {
  const { start, end, delta } = change;
  const keys = new Map<string, string | null>();
  for (const entry of previous) {
    if (!entry.materialized) continue;
    for (const { id, part } of entry.objects) {
      const from = entry.block.from + part.from,
        to = entry.block.from + part.to;
      const add = (a: number, b: number) => {
        const key = partKey(part, a, b);
        keys.set(key, keys.has(key) ? null : id);
      };
      if (to <= start) add(from, to);
      else if (from >= end) add(from + delta, to + delta);
      if (
        from <= start &&
        end <= to &&
        (from < start || end < to || part.access === "field") &&
        (start !== end || delta !== 0)
      )
        add(from, to + delta);
    }
  }
  return keys;
}

// Stable Visual consumes source links independently of the experimental
// viewport, math history and edit planner. Read once per editor mount.
export function stableCompilerEnabled() {
  if (!import.meta.env.DEV) return false;
  try {
    return localStorage.getItem("scient.compiler") !== "off";
  } catch {
    return false;
  }
}

export class LiveIndex {
  revision = "";
  entries: Entry[] = [];
  private projection?: LatexVisualDocument;
  private installed?: VisualProjectSource;
  private fileRevisions: {
    contents: string | undefined;
    revision: string | undefined;
    documentId: string | undefined;
    editVersion: number | undefined;
  }[] = [];
  private graph: LiveDependencies | undefined;
  private source = "";
  get needsDiscovery() {
    return this.graph === undefined;
  }
  private currentReading(revision: string, project = this.installed) {
    return (
      project &&
      revision === this.revision &&
      project.editorSnapshot.id === revision &&
      project.document.source === this.source &&
      project.document.paths.length === this.fileRevisions.length &&
      project.document.paths.every((path, i) => {
        const file = project.files.get(path),
          prior = this.fileRevisions[i]!;
        return (
          file &&
          !file.truncated &&
          file.contents === prior.contents &&
          file.revision === prior.revision &&
          file.owner?.documentId === prior.documentId &&
          file.owner?.editVersion === prior.editVersion
        );
      })
    );
  }
  // The compiler may reuse validation only within the exact, complete root.
  // This is a scheduling hint. Every emitted patch still needs the write planner.
  compilationBase(project: VisualProjectSource | null | undefined, revision: string) {
    if (
      !project ||
      !this.currentReading(revision) ||
      project.editorSnapshot.id !== revision ||
      project.document.paths.length !== 1 ||
      project.document.incomplete ||
      project.document.errors.length ||
      project.document.missing.length ||
      project.document.changesIncludes ||
      project.document.source !== this.source ||
      project.editorSnapshot.setupSource !== this.source ||
      this.setup !== this.source
    )
      return;
    const path = project.document.paths[0]!;
    const file = project.files.get(path),
      prior = this.fileRevisions[0]!;
    if (
      !file?.owner ||
      file.truncated ||
      file.owner.documentId !== prior.documentId ||
      file.owner.editVersion !== prior.editVersion ||
      project.editorSnapshot.rootSource !== file.contents
    )
      return;
    const span = project.document.spans;
    if (
      span.length !== 1 ||
      span[0]!.path !== path ||
      span[0]!.from !== 0 ||
      span[0]!.sourceFrom !== 0 ||
      span[0]!.to !== this.source.length ||
      !file.contents.startsWith(this.source)
    )
      return;
    return revision;
  }

  prepareDependencies(revision: string) {
    if (!this.projection || !this.installed || !this.currentReading(revision))
      return wide(revision, "stale revision");
    if (!this.graph) {
      const graph = new LiveDependencies(revision);
      graph.discover(this.projection, this.installed, this.entries);
      this.graph = graph;
      const result = graph.status();
      traceLive("graph", [
        result.reason ?? "ready",
        result.blocks,
        result.edges,
        result.sites,
        ...this.entries.slice(0, 8).map((e) => e.id),
      ]);
    }
    return this.graph.status();
  }
  forward(revision: string, blockId: string) {
    if (!this.currentReading(revision)) return wide(revision, "stale revision");
    return this.graph?.forward(blockId, this.entries) ?? wide(revision, "not indexed");
  }
  affectedBy(revision: string, query: DependencyQuery) {
    if (!this.currentReading(revision)) return wide(revision, "stale revision");
    return this.graph?.affected(query, this.entries) ?? wide(revision, "not indexed");
  }
  private generation = 0;
  private setup = "";
  private dependenciesByEntry = new WeakMap<
    LatexVisualSourceBlock,
    ReturnType<typeof dependencies>
  >();
  dependenciesFor(block: LatexVisualSourceBlock) {
    let refs = this.dependenciesByEntry.get(block);
    if (!refs) {
      refs = dependencies(block.source);
      this.dependenciesByEntry.set(block, refs);
    }
    return refs;
  }

  // Called only after the ordinary planner accepts the physical edit. A
  // skipped revision (e.g. batched React updates) deliberately loses the proof.
  private pending?: { next: string; edit: LatexSourceEdit } | undefined;
  accepted(base: string, next: string, edit: LatexSourceEdit) {
    this.pending = base === this.revision ? { next, edit } : undefined;
  }

  install(doc: LatexVisualDocument, project: VisualProjectSource, base = this.revision) {
    const snapshot = project.editorSnapshot;
    if (
      base !== this.revision ||
      doc.source !== snapshot.source ||
      doc.source !== project.document.source ||
      doc.generated ||
      this.revision === snapshot.id
    )
      return null;
    const previous = this.entries;
    const edit = this.pending?.next === snapshot.id ? this.pending.edit : undefined;
    this.pending = undefined;
    let proof =
      edit &&
      this.installed &&
      this.setup === this.source &&
      snapshot.setupSource === doc.source &&
      (this.projection?.setup?.math.packages.preamble === doc.setup?.math.packages.preamble ||
        (this.projection?.setup?.math.packages.preamble.length === this.source.length &&
          doc.setup?.math.packages.preamble.length === doc.source.length))
        ? transition(this.installed, project, edit)
        : null;
    const updated: string[] = [],
      added: string[] = [],
      removed: string[] = [],
      diagnostics: string[] = [];
    const next = new Array<Entry>(doc.blocks.length);
    let left = 0,
      oldEnd = previous.length,
      newEnd = next.length;
    const same = (entry: Entry, block: LatexVisualSourceBlock, delta: number) =>
      entry.block.from + delta === block.from &&
      entry.block.to + delta === block.to &&
      entry.block.source === block.source &&
      entry.block.node.type === block.node.type &&
      entry.block.editable === block.editable &&
      entry.block.node.attrs?.lockedSource === block.node.attrs?.lockedSource;
    // Single pass over the existing block directory. Unchanged entries
    // retain even previously materialized parts on a worker clone.
    if (proof) {
      while (left < oldEnd && left < newEnd) {
        const old = previous[left]!,
          block = doc.blocks[left]!;
        if (old.block.to > proof.start || !same(old, block, 0)) break;
        next[left++] = old.shifted(block);
      }
      while (left < oldEnd && left < newEnd) {
        const old = previous[oldEnd - 1]!,
          block = doc.blocks[newEnd - 1]!;
        if (old.block.from < proof.end || !same(old, block, proof.delta)) break;
        oldEnd--;
        next[--newEnd] = old.shifted(block);
      }
    }
    // A plain-looking byte change could be inside a definition, header
    // or other unsupported object. Check the changed window, never a
    // guessed common prefix of identical strings.
    const ordinary = (b: LatexVisualSourceBlock) =>
      b.editable &&
      !b.node.attrs?.lockedSource &&
      (b.node.type === "paragraph" || b.node.type === "latexDisplayMath") &&
      !this.dependenciesFor(b).length;
    if (
      proof &&
      (oldEnd - left > 2 ||
        newEnd - left > 2 ||
        previous.slice(left, oldEnd).some((e) => !ordinary(e.block)) ||
        doc.blocks.slice(left, newEnd).some((b) => !ordinary(b)))
    ) {
      proof = null;
      left = 0;
      oldEnd = previous.length;
      newEnd = next.length;
    }
    const reused = left + next.length - newEnd;
    const prior = previous[left]?.block,
      one = doc.blocks[left];
    const local = !!(
      proof &&
      oldEnd - left === 1 &&
      newEnd - left === 1 &&
      prior &&
      one &&
      prior.node.type === one.node.type &&
      prior.from === one.from &&
      prior.to + proof.delta === one.to &&
      prior.from <= proof.start &&
      proof.end <= prior.to
    );
    if (!local) this.generation++;
    const retired = new Set<string>();
    for (let i = left; i < oldEnd; i++) previous[i]!.visitIds((id) => retired.add(id));
    // Split and join change the parent. Only carry nested parts whose
    // complete mapped bounds, role and access are unambiguous.
    const keys = proof ? candidates(previous.slice(left, oldEnd), proof) : null;
    let parsed = 0,
      retainedParts = 0;
    for (let i = left; i < newEnd; i++) {
      const block = doc.blocks[i]!;
      const id = local ? previous[i]!.id : allocate("block");
      if (local) {
        retired.delete(id);
        updated.push(id);
      } else added.push(id);
      if (!block.editable) diagnostics.push(id);
      let objects: LiveObject[] | undefined;
      if (keys?.size) {
        parsed++;
        objects = partsOf(block).map((part) => {
          const old = keys.get(partKey(part, block.from + part.from, block.from + part.to));
          if (old && retired.delete(old)) {
            retainedParts++;
            updated.push(old);
            return { id: old, part };
          }
          const fresh = allocate(part.role);
          added.push(fresh);
          return { id: fresh, part };
        });
      }
      next[i] = new Entry(block, id, objects);
    }
    for (const id of retired) removed.push(id);
    if (this.graph && !this.currentReading(base)) this.graph = undefined;
    const resetReason =
      !local && this.graph && this.installed
        ? project.document.incomplete || project.document.missing.length
          ? "incomplete project"
          : project.document.paths.some(
                (path) =>
                  this.installed!.files.get(path)?.owner?.documentId !==
                  project.files.get(path)?.owner?.documentId,
              )
            ? "changed owner"
            : this.setup !== this.source ||
                snapshot.setupSource !== doc.source ||
                this.projection?.setup?.math.packages.preamble !== doc.setup?.math.packages.preamble
              ? "changed setup"
              : undefined
        : undefined;
    const impact = this.graph?.advance(
      base,
      snapshot.id,
      previous,
      edit?.source === this.source ? edit : undefined,
      local ? proof : null,
      left,
      resetReason,
    ) ?? { ...wide(snapshot.id, "not indexed"), scanned: 0 };
    if (impact.kind === "wide" && (!local || this.graph?.status().revision !== snapshot.id))
      this.graph = undefined;
    this.projection = doc;
    this.installed = project;
    this.fileRevisions = project.document.paths.map((path) => {
      const file = project.files.get(path);
      return {
        contents: file?.truncated ? undefined : file?.contents,
        revision: file?.revision,
        documentId: file?.owner?.documentId,
        editVersion: file?.owner?.editVersion,
      };
    });
    this.entries = next;
    this.setup = snapshot.setupSource;
    this.source = doc.source;
    this.revision = snapshot.id;
    const region =
      local && one ? { from: one.from, to: one.to } : { from: 0, to: doc.source.length };
    const work = { parsed, retainedParts, retainedBlocks: reused + Number(local) };
    if (import.meta.env.DEV) {
      const detail: (string | boolean | number)[] = [
        local,
        reused,
        added.length,
        updated.length,
        removed.length,
        region.to - region.from,
      ];
      if (this.graph) {
        detail.push(
          impact.kind,
          impact.kind === "known" ? impact.blocks[0]! : impact.reason,
          impact.scanned,
        );
        for (let i = 0; i < Math.min(8, next.length); i++) detail.push(next[i]!.id);
      }
      traceLive("delta", detail);
    }
    return {
      base,
      revision: this.revision,
      generation: this.generation,
      local,
      region,
      added,
      updated,
      removed,
      diagnostics,
      reused,
      work,
      impact,
    };
  }

  // The directory is ordered. An insertion shared by two blocks needs
  // affinity, so leave it to the planner without issuing a target.
  private covering(from: number, to: number) {
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to < from) return null;
    let lo = 0,
      hi = this.entries.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const end = this.entries[mid]!.block.to;
      if (end < from || (end === from && from < to)) lo = mid + 1;
      else hi = mid;
    }
    const entry = this.entries[lo];
    return entry &&
      entry.block.from <= from &&
      to <= entry.block.to &&
      !(from === to && this.entries[lo + 1]?.block.from === from)
      ? entry
      : null;
  }

  // A directory lookup does not parse the block or grant edit permission.
  // React can rebuild the file map without changing a single file. Check
  // every version against the installed snapshot, not map identity.
  sourceLink(
    doc: LatexVisualDocument,
    project: VisualProjectSource | null | undefined,
    from: number,
    to: number,
  ) {
    if (
      !project ||
      doc !== this.projection ||
      project.document !== this.installed?.document ||
      project.editorSnapshot !== this.installed.editorSnapshot ||
      !this.currentReading(this.revision, project) ||
      from >= to
    )
      return null;
    const entry = this.covering(from, to);
    if (!entry) return null;
    const origin = projectSelectionRange(project, this.revision, { from, to });
    return origin && { ...origin, blockId: entry.id };
  }

  // One assembled occurrence, not a physical-file guess. Consumers must
  // retain the revision with the result. This is never edit authority.
  definitionAt(project: VisualProjectSource, revision: string, at: number, name: string) {
    const doc = this.projection;
    if (
      !doc ||
      revision !== this.revision ||
      project.document.incomplete ||
      project.document !== this.installed?.document ||
      project.files !== this.installed.files ||
      project.document.missing?.length ||
      !this.currentReading(revision) ||
      this.setup !== project.editorSnapshot.setupSource ||
      !/^[A-Za-z@]+$/u.test(name)
    )
      return null;
    const origin = projectSelectionRange(project, revision, { from: at, to: at + 1 });
    if (!origin) return null;
    const meaning = visualDefinitionAt(doc, at, name);
    if (!meaning) return null;
    // Associate on demand. A persistent ID identifies the use site,
    // never its binding. Even a surviving use must read the new scope.
    const entry = this.covering(at, at + 1);
    const object = entry?.objects.findLast(
      ({ part }) => entry.block.from + part.from <= at && at < entry.block.from + part.to,
    );
    return { ...origin, meaning, blockId: entry?.id, objectId: object?.id };
  }

  // MathLive's input range is translated by narrowMathFieldEdit first. Only
  // the exact resulting patch can select a physical part, never pointer geometry.
  target(project: VisualProjectSource, edit: LatexSourceEdit) {
    if (
      edit.root ||
      edit.physical ||
      edit.patches.length !== 1 ||
      project.document.incomplete ||
      project.document.missing.length ||
      project.document.errors.length ||
      project.editorSnapshot.setupSource !== this.setup ||
      edit.source !== this.source ||
      this.revision !== project.editorSnapshot.id
    )
      return null;
    const patch = edit.patches[0]!;
    if (
      !Number.isSafeInteger(patch.start) ||
      !Number.isSafeInteger(patch.end) ||
      patch.end < patch.start
    )
      return null;
    const entry = this.covering(patch.start, patch.end);
    if (!entry) return null;
    const { block, objects } = entry;
    const object = objects.findLast(
      ({ part: p }) =>
        (p.role === "denominator" || p.role === "numerator" || p.access === "text") &&
        block.from + p.from <= patch.start &&
        block.from + p.to >= patch.end,
    );
    if (!object) return null;
    const { part, id } = object;
    const origin = liveOrigin(project, project.editorSnapshot, block, part, true);
    if (!origin?.physical.owner) return null;
    // Autosave can renew disk metadata without a new editor snapshot.
    // Rebind to the current range only for the same live owner, edit
    // version and complete bytes. The planner still checks the live lease.
    const { physical, assembled } = origin;
    const before = this.installed?.document;
    if (!before) return null;
    if (before !== project.document) {
      const span = assembledRangeSpan(before, assembled.from, assembled.to);
      if (
        !span ||
        span.path !== physical.path ||
        span.occurrence !== physical.occurrence ||
        span.sourceFrom + assembled.from - span.from !== physical.from
      )
        return null;
    }
    const installed = this.fileRevisions[before.paths.indexOf(physical.path)];
    if (
      !installed ||
      installed.documentId !== origin.physical.owner.documentId ||
      installed.editVersion !== origin.physical.owner.editVersion ||
      installed.contents !== project.files.get(origin.physical.path)?.contents
    )
      return null;
    const offset = patch.start - origin.assembled.from;
    const start = origin.physical.from + offset,
      end = start + patch.end - patch.start;
    const actual = project.files.get(origin.physical.path)!.contents.slice(start, end);
    if (actual !== patch.expected) return null;
    return { origin: { ...origin, id }, blockId: entry.id, role: part.role, offset, start, end };
  }
}

// Use the already projected blocks, including linked chapters. Each reading
// owns its own file stamps: autosave can change them without changing the
// editor snapshot id. Expose only links and a validation hint to stable Visual.
export function compileScientTeXReading(
  doc: LatexVisualDocument,
  snapshot: LatexEditorSourceSnapshot,
  root: string,
  project: VisualProjectSource | null | undefined,
) {
  if (!project || snapshot !== project.editorSnapshot) return null;
  const { document, files } = project;
  if (
    document.incomplete ||
    document.changesIncludes ||
    document.missing.length ||
    document.errors.length ||
    document.paths[0] !== root ||
    snapshot.rootSource !== files.get(root)?.contents ||
    document.paths.some((path) => files.get(path)?.truncated !== false)
  )
    return null;
  const index = new LiveIndex();
  if (!index.install(doc, project)) return null;
  traceLive("reading", [document.paths.length, document.spans.length, index.entries.length]);
  return {
    sourceLink: index.sourceLink.bind(index),
    compilationBase(
      projection: LatexVisualDocument,
      current: LatexEditorSourceSnapshot,
      next: VisualProjectSource | null | undefined,
    ) {
      // Never rebuild the directory in the input task. A just-accepted edit
      // can outrun the idle installation, in which case validate normally.
      if (
        projection !== doc ||
        snapshot !== current ||
        next?.editorSnapshot !== snapshot ||
        next.document !== document ||
        document.paths.length !== 1 ||
        document.paths[0] !== root ||
        doc.rawBlocks ||
        doc.setup?.opaque ||
        doc.setup?.standaloneFragment
      )
        return;
      const before = files.get(root);
      const file = next.files.get(root);
      if (
        !before ||
        !file ||
        before.revision !== file.revision ||
        before.contents !== file.contents
      )
        return;
      return index.compilationBase(next, snapshot.id);
    },
  };
}
