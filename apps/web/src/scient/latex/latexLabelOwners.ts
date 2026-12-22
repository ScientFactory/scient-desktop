import type { JSONContent } from "@tiptap/core";
import { latexLabelFacts } from "./latexLabelAuthoring";
import {
  latexSourceArgument as argument,
  latexSpacesEnd,
  latexDocumentBoundary,
} from "./latexSourceSyntax";

/**
 * What numbers a label: the source of the step TeX attaches it to (a numbered heading, item,
 * equation or row, theorem, caption or footnote), "none" before any, "unknown" when a step
 * Visual cannot read may come between.
 */
type Owner = { readonly from: number; readonly to: number } | "none" | "unknown";

const HEADINGS = new Set(
  "part chapter section subsection subsubsection paragraph subparagraph".split(" "),
);
const STEPS = new Set("caption captionof subcaption refstepcounter".split(" "));
const NUMBERED_MATH = new Set(
  "equation align gather multline flalign alignat xalignat eqnarray subequations".split(" "),
);
const ROWS = new Set("align gather flalign alignat xalignat eqnarray".split(" "));
const NUMBERED_LISTS = new Set("enumerate enumerate* compactenum asparaenum inparaenum".split(" "));
const OTHER_LISTS = new Set(
  "itemize itemize* description description* compactitem asparaitem inparaitem compactdesc".split(
    " ",
  ),
);
// Environments that step no counter of their own.
const PLAIN = new Set(
  [
    "document center flushleft flushright quote quotation verse minipage abstract proof",
    "tabular tabular* tabularx tabulary array longtable figure figure* table table*",
    "subfigure subtable wrapfigure wraptable titlepage multicols multicols* small footnotesize",
    "equation* align* gather* multline* flalign* alignat* eqnarray* displaymath math split",
    "aligned gathered alignedat cases matrix pmatrix bmatrix vmatrix Vmatrix smallmatrix",
    "thebibliography trivlist list frame block",
  ]
    .join(" ")
    .split(" "),
);

type LabelFacts = ReturnType<typeof latexLabelFacts>;
const cache = new WeakMap<LabelFacts, ReadonlyMap<string, Owner>>();

/** Each label key in the document body and what numbers it; a repeated key is "unknown". */
function labelOwners(facts: LabelFacts): ReadonlyMap<string, Owner> {
  const cached = cache.get(facts);
  if (cached) return cached;
  const { source, commands } = facts;
  // \newtheorem{name} environments step their counter; \newtheorem*{name} ones step none.
  const theorems = new Set<string>();
  const unnumbered = new Set<string>();
  const boundary = latexDocumentBoundary(source);
  const from = boundary?.bodyFrom ?? 0;
  const to = boundary?.bodyTo ?? source.length;
  for (const command of commands) {
    if (command.name !== "newtheorem" && command.name !== "declaretheorem") continue;
    const starred = command.name === "newtheorem" && source[command.to] === "*";
    const at = command.to + Number(starred);
    const name = argument(source, argument(source, at, "[", "]")?.end ?? at);
    if (name) (starred ? unnumbered : theorems).add(name.value);
  }
  const owners = new Map<string, Owner>();
  const scopes: { name: string; outer: Owner }[] = [];
  const notes: { to: number; owner: Owner }[] = [];
  let current: Owner = "none";
  for (const command of commands) {
    if (command.from < from || command.from >= to) continue;
    const { name } = command;
    if (name === "begin" || name === "end") {
      const environment = argument(source, command.to)?.value;
      if (!environment) continue;
      if (name === "end") {
        const at = scopes.findLastIndex((scope) => scope.name === environment);
        if (at >= 0) current = scopes.splice(at)[0]!.outer;
        continue;
      }
      scopes.push({ name: environment, outer: current });
      if (NUMBERED_MATH.has(environment) || theorems.has(environment)) current = command;
      else if (
        !PLAIN.has(environment) &&
        !unnumbered.has(environment) &&
        !NUMBERED_LISTS.has(environment) &&
        !OTHER_LISTS.has(environment)
      )
        current = "unknown";
    } else if (HEADINGS.has(name)) {
      if (source[command.to] !== "*") current = command;
    } else if (STEPS.has(name)) current = command;
    else if (name === "item") {
      const list = scopes.findLast(
        (scope) => NUMBERED_LISTS.has(scope.name) || OTHER_LISTS.has(scope.name),
      );
      const marker = source[latexSpacesEnd(source, command.to)] === "[";
      if (list && NUMBERED_LISTS.has(list.name) && !marker) current = command;
    } else if (name === "\\") {
      if (ROWS.has(scopes.at(-1)?.name ?? "")) current = command;
    } else if (name === "footnote") {
      const text = argument(source, command.to);
      if (text) notes.push({ to: text.to, owner: command });
    } else if (name === "label") {
      const key = argument(source, command.to)?.value;
      if (!key) continue;
      const note = notes.findLast((entry) => command.from < entry.to);
      owners.set(key, owners.has(key) ? "unknown" : (note?.owner ?? current));
    }
  }
  cache.set(facts, owners);
  return owners;
}

/**
 * Whether an edit moves a referenced label away from what numbers it: the key is in the
 * document before and after, and the step TeX attaches it to after is not the same source
 * moved by `patches`, or cannot be read. A reference anywhere in the document counts, and any
 * label does when other files of the project may refer to it.
 */
export function latexMovesReferencedLabel(
  before: string,
  after: string,
  patches: readonly {
    readonly start: number;
    readonly end: number;
    readonly replacement: string;
  }[],
): boolean {
  if (!patches.length) return false;
  const facts = latexLabelFacts(before);
  const { targets, incomplete } = facts.inventory;
  // Other files may refer to any label in a fragment or an incomplete document.
  const all = incomplete || !/\\begin\s*\{document\}/u.test(before);
  const referenced = (key: string) => all || (facts.definitions.has(key) && facts.uses.has(key));
  if (!targets.some((target) => referenced(target.key))) return false;
  const was = labelOwners(facts);
  const now = labelOwners(latexLabelFacts(after));
  // Each patch without the text it writes back as it was.
  const changed = patches.map(({ start, end, replacement }) => {
    const old = before.slice(start, end);
    let head = 0;
    while (head < old.length && old[head] === replacement[head]) head += 1;
    let tail = 0;
    while (
      tail < old.length - head &&
      tail < replacement.length - head &&
      old.at(-1 - tail) === replacement.at(-1 - tail)
    )
      tail += 1;
    return {
      start: start + head,
      end: end - tail,
      replacement: replacement.slice(head, replacement.length - tail),
    };
  });
  for (const [key, owner] of was) {
    const next = now.get(key);
    if (next === undefined || owner === "unknown" || !referenced(key)) continue;
    if (owner === "none" || next === "none" || next === "unknown") {
      if (owner !== next) return true;
      continue;
    }
    if (moved(owner, changed) !== next.from) return true;
  }
  return false;
}

/** Where untouched source at `token` is after `patches`; null when a patch reaches into it. */
function moved(
  token: { readonly from: number; readonly to: number },
  patches: readonly {
    readonly start: number;
    readonly end: number;
    readonly replacement: string;
  }[],
): number | null {
  let shift = 0;
  for (const patch of patches) {
    if (
      patch.start === patch.end
        ? patch.start > token.from && patch.start < token.to
        : patch.start < token.to && patch.end > token.from
    )
      return null;
    if (patch.end <= token.from) shift += patch.replacement.length - (patch.end - patch.start);
  }
  return token.from + shift;
}

const isLabel = (node: JSONContent) =>
  node.type === "latexInlineCommand" && node.attrs?.name === "label";

/** Inline content without its labels, as the text around them reads. */
export function latexWithoutLabels(content: readonly JSONContent[]): JSONContent[] {
  return content.filter((node) => !isLabel(node));
}

/** A pure transposition must carry every label's original numbering token.
 * Ordinary edits continue to use the stricter stationary-owner check. */
export function latexSwapPreservesOwners(
  before: string,
  after: string,
  a: number,
  b: number,
  c: number,
) {
  if (
    !(0 <= a && a < b && b < c && c <= before.length) ||
    after !== before.slice(0, a) + before.slice(b, c) + before.slice(a, b) + before.slice(c)
  )
    return false;
  const was = labelOwners(latexLabelFacts(before));
  const now = labelOwners(latexLabelFacts(after));
  if (was.size !== now.size) return false;
  for (const [key, owner] of was) {
    const next = now.get(key);
    if (!next || typeof owner === "string" || typeof next === "string") return false;
    const shift = owner.from < a || owner.from >= c ? 0 : owner.from < b ? c - b : a - b;
    if (owner.from + shift !== next.from || owner.to + shift !== next.to) return false;
  }
  return true;
}
