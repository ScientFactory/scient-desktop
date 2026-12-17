import { sha256 } from "@noble/hashes/sha2";
import { deflateSync, inflateSync, strFromU8, strToU8 } from "fflate";
import type { JSONContent } from "@tiptap/core";
import type { Node as DocumentNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { ReplaceStep, type Step } from "@tiptap/pm/transform";
import { LatexSourceStep } from "./LatexSourceStep";
import { serializedVisualDocument } from "./visualDocumentJson";
import { LATEX_WRAPPER_COMPOSITION, LATEX_WRAPPER_EDIT } from "./latexWrapperTyping";
import {
  latexVisualNodeSignature,
  latexVisualPrintsAlike,
  projectLatexVisualDocument,
} from "./latexVisualDocument";

/** Source history annotations have no content or positional effect. */
export function isSourceHistoryAnnotation(step: Step): boolean {
  return step instanceof LatexSourceStep && step.from === step.to && step.slice.size === 0;
}

/** Classify editor operations only. No source parsing, serialization or TeX checks. */
export function isOrdinaryTyping(transaction: Transaction): boolean {
  // An edit across a wrapper's edge is checked before it shows: it may be refused. The deletion
  // a composition starts with waits for the composed text, which is typing.
  if (transaction.getMeta(LATEX_WRAPPER_COMPOSITION)) return true;
  if (transaction.getMeta(LATEX_WRAPPER_EDIT)) return false;
  let textChanged = false;
  const ordinary = transaction.steps.every((step, index) => {
    if (isSourceHistoryAnnotation(step)) return true;
    if (!(step instanceof ReplaceStep)) return false;
    textChanged = true;
    const doc = transaction.docs[index]!;
    const from = doc.resolve(step.from);
    const to = doc.resolve(step.to);
    if (
      !from.sameParent(to) ||
      !["paragraph", "heading"].includes(from.parent.type.name) ||
      step.slice.openStart !== 0 ||
      step.slice.openEnd !== 0
    )
      return false;
    let textOnly = true;
    from.parent.nodesBetween(from.parentOffset, to.parentOffset, (node: DocumentNode) => {
      if (!node.isText) textOnly = false;
      return textOnly;
    });
    step.slice.content.forEach((node) => {
      if (!node.isText) textOnly = false;
    });
    return textOnly;
  });
  return ordinary && textChanged;
}

/** Reuse the projection's editing capabilities; inspect only the changed text slot. */
export function isSourceOwnedTyping(
  transaction: Transaction,
  editableBlock: (index: number) => boolean,
): boolean {
  if (!isOrdinaryTyping(transaction)) return false;
  return transaction.steps.every((step, index) => {
    if (isSourceHistoryAnnotation(step)) return true;
    if (!(step instanceof ReplaceStep)) return false;
    const from = transaction.docs[index]!.resolve(step.from);
    if (!editableBlock(from.index(0))) return false;
    for (let depth = 1; depth <= from.depth; depth++)
      if (from.node(depth).attrs.editable === false) return false;
    // New formatting needs its own capability/package check. Continuing an
    // existing style needs only escaping and patching its text argument.
    const marks = from.marks();
    let existingStyle = true;
    // The piece a composition's deletion leaves carries the wrappers that stood there.
    if (transaction.getMeta(LATEX_WRAPPER_COMPOSITION)) return true;
    step.slice.content.forEach((node) => {
      if (node.marks.some((mark) => !marks.some((existing) => existing.eq(mark))))
        existingStyle = false;
    });
    return existingStyle;
  });
}

/** A list or a quote, whose children carry ids of their own level, or another block. */
const blockLevel = (type: string | undefined) =>
  type === "bulletList" || type === "orderedList" ? "list" : type === "blockquote" ? type : "";

function visualNodeOrigin(node: JSONContent): string | number | null {
  if (node.type === "listItem")
    return typeof node.attrs?.sourceMeta?.from === "number" ? node.attrs.sourceMeta.from : null;
  return typeof node.attrs?.sourceId === "string" ? node.attrs.sourceId : null;
}

/** Enter may consume whitespace, but every surviving inline token must agree. */
function matchesItemFragments(original: JSONContent, fragments: readonly JSONContent[]): boolean {
  if (fragments.length === 1)
    return latexVisualNodeSignature(original) === latexVisualNodeSignature(fragments[0]!);
  if (
    original.content?.length !== 1 ||
    original.content[0]?.type !== "paragraph" ||
    fragments.some((item) => item.content?.length !== 1 || item.content[0]?.type !== "paragraph")
  )
    return false;
  const units = (paragraph: JSONContent): JSONContent[] =>
    (paragraph.content ?? []).flatMap((node) =>
      node.type === "text" ? Array.from(node.text ?? "", (text) => ({ ...node, text })) : [node],
    );
  const previous = units(original.content[0]);
  let at = 0;
  for (const item of fragments) {
    const paragraph = item.content![0]!;
    if (
      latexVisualNodeSignature({ ...original.content[0], content: [] }) !==
      latexVisualNodeSignature({ ...paragraph, content: [] })
    )
      return false;
    for (const node of units(paragraph)) {
      const key = latexVisualNodeSignature(node);
      while (
        previous[at]?.type === "text" &&
        /^\s+$/u.test(previous[at]!.text ?? "") &&
        latexVisualNodeSignature(previous[at]!) !== key
      )
        at++;
      if (!previous[at] || latexVisualNodeSignature(previous[at++]!) !== key) return false;
    }
  }
  return previous.slice(at).every((node) => node.type === "text" && /^\s*$/u.test(node.text ?? ""));
}

/**
 * Live edits keep their item origin; recovered splits must prove their correspondence.
 * -1 marks a live item new to this list: moved in from another list or created.
 */
function listItemOrigins(
  content: JSONContent,
  before: JSONContent,
  live: boolean,
): number[] | null {
  const proposed = content.content ?? [];
  const original = before.content ?? [];
  // A live item is its offset and its authored bytes: offsets count from each
  // list's own start, so an item from another list can share one, not both.
  const identity = (item: JSONContent) =>
    live
      ? `${visualNodeOrigin(item)}\u0000${String(item.attrs?.sourceMeta?.source ?? "")}`
      : visualNodeOrigin(item);
  const groups = new Map<unknown, { items: JSONContent[]; indexes: number[] }>();
  const result: number[] = [];
  for (const [index, item] of proposed.entries()) {
    const hint = visualNodeOrigin(item);
    if (typeof hint !== "number" || !Number.isSafeInteger(hint)) {
      if (!live) return null;
      result[index] = -1;
      continue;
    }
    let group = groups.get(identity(item));
    if (!group) {
      group = { items: [], indexes: [] };
      groups.set(identity(item), group);
    }
    group.items.push(item);
    group.indexes.push(index);
  }
  const used = new Set<number>();
  for (const [hint, group] of groups) {
    // A live transaction already identifies its item, even when text repeats.
    // Only recovered input needs to rediscover ownership from its semantics.
    let owner = live ? original.findIndex((item) => identity(item) === hint) : -1;
    // A draft stores no item markers: an item moved whole is its origin's when its
    // content still reads the same.
    if (!live && group.items.length === 1) {
      const body = (item: JSONContent) =>
        latexVisualNodeSignature({ type: item.type!, content: item.content ?? [] });
      const hinted = original.findIndex((item) => visualNodeOrigin(item) === hint);
      if (hinted >= 0 && body(original[hinted]!) === body(group.items[0]!)) owner = hinted;
    }
    if (!live && owner === -1)
      for (const [index, item] of original.entries()) {
        if (!matchesItemFragments(item, group.items)) continue;
        if (owner !== -1) return null;
        owner = index;
      }
    // An item moved in whole keeps its own origin; a split of one cannot tell its parts apart.
    if (live && owner === -1 && group.items.length === 1) {
      result[group.indexes[0]!] = -1;
      continue;
    }
    if (owner === -1 || used.has(owner)) return null;
    used.add(owner);
    for (const index of group.indexes) result[index] = owner;
  }
  return result;
}

function detachedTableSourceMeta(node: JSONContent): unknown {
  if (
    node.type !== "latexRichPreview" ||
    node.attrs?.kind !== "table" ||
    node.attrs.sourceId != null ||
    typeof node.attrs.raw !== "string"
  )
    return undefined;
  // The retained raw seed is authored input, not a native document range.
  // Reparse only the supported single table and borrow its internal syntax map.
  const seed = projectLatexVisualDocument(node.attrs.raw).content.content;
  const table = seed?.length === 1 ? seed[0] : undefined;
  return table?.type === node.type &&
    table.attrs?.kind === "table" &&
    table.attrs.editable === true &&
    table.attrs.raw === node.attrs.raw
    ? table.attrs.sourceMeta
    : undefined;
}

/**
 * Rebind syntax trivia to the current projection without changing authored
 * content. Split origins must agree with surviving semantic evidence; return
 * null on ambiguous recovery so the caller retains the authored input visibly.
 */
export function rebindVisualTypingContent(
  content: JSONContent,
  baseline: JSONContent,
  before?: JSONContent,
): JSONContent | null {
  if (content === baseline) return content;
  // A live insertion has no earlier/native counterpart to rebind. Its detached
  // parser facts describe the newly authored raw block, not an existing owner.
  // Keep those in memory so table/description serializers can admit the edit;
  // recovery persistence still removes sourceMeta through authoredAttributes.
  if (
    before &&
    !before.type &&
    !baseline.type &&
    content.attrs?.sourceId == null &&
    content.attrs?.sourceMeta != null
  )
    return content;
  const list = content.type === "bulletList" || content.type === "orderedList";
  const baselineList = baseline.type === "bulletList" || baseline.type === "orderedList";
  const originalItems = before ?? baseline;
  // A live edit binds items by origin, so a reorder or a move between lists
  // keeps each item's own source; recovered input binds by position unless split or moved.
  const moved = content.content?.some((item, index) => {
    const origin = visualNodeOrigin(item);
    return (
      typeof origin === "number" &&
      origin !== visualNodeOrigin(originalItems.content?.[index] ?? {}) &&
      (originalItems.content ?? []).some((original) => visualNodeOrigin(original) === origin)
    );
  });
  const splitOrigins =
    list &&
    baselineList &&
    (before !== undefined || moved || content.content?.length !== originalItems.content?.length)
      ? listItemOrigins(content, originalItems, before !== undefined)
      : undefined;
  if (
    splitOrigins === null ||
    (splitOrigins && originalItems.content?.length !== baseline.content?.length)
  )
    return null;
  if (
    splitOrigins?.some(
      (index) =>
        index >= 0 &&
        latexVisualNodeSignature(originalItems.content![index]!) !==
          latexVisualNodeSignature(baseline.content![index]!),
    )
  )
    return null;
  const detachedTable =
    content.type === "latexRichPreview" &&
    content.attrs?.kind === "table" &&
    content.attrs.sourceId == null;
  const sameOwner =
    (content.type === baseline.type ||
      (list && baselineList) ||
      (before?.type !== undefined && before.type === baseline.type)) &&
    (!detachedTable ||
      (baseline.attrs?.kind === "table" && baseline.attrs.raw === content.attrs?.raw));
  const sourceId = sameOwner ? baseline.attrs?.sourceId : undefined;
  // A row or column change replaces a table's source in place. Its new
  // metadata describes that new source; the old metadata never does.
  const replacedTable =
    content.type === "latexRichPreview" &&
    content.attrs?.kind === "table" &&
    baseline.attrs?.kind === "table" &&
    typeof content.attrs.raw === "string" &&
    content.attrs.raw !== baseline.attrs.raw &&
    content.attrs.sourceMeta != null;
  const sourceMeta = sameOwner
    ? replacedTable
      ? content.attrs!.sourceMeta
      : baseline.attrs?.sourceMeta
    : detachedTableSourceMeta(content);
  const changedAttrs =
    content.attrs?.sourceId !== sourceId || content.attrs?.sourceMeta !== sourceMeta;
  let attrs = content.attrs;
  if (changedAttrs) {
    attrs = { ...attrs };
    delete attrs.sourceId;
    delete attrs.sourceMeta;
    if (sourceId !== undefined) attrs.sourceId = sourceId;
    if (sourceMeta !== undefined) attrs.sourceMeta = sourceMeta;
  }
  let children: JSONContent[] | undefined;
  let origins: Map<string | number, number> | undefined;
  for (const [index, node] of (content.content ?? []).entries()) {
    let originalIndex = splitOrigins?.[index] ?? index;
    if (before && !list && (node.type === "listItem" || (node.attrs && "sourceId" in node.attrs))) {
      const key = visualNodeOrigin(node);
      if (key === null) originalIndex = -1;
      else if (visualNodeOrigin(before.content?.[index] ?? {}) !== key) {
        if (!origins) {
          origins = new Map();
          before.content?.forEach((item, at) => {
            const owner = visualNodeOrigin(item);
            if (owner !== null && !origins!.has(owner)) origins!.set(owner, at);
          });
        }
        originalIndex = origins.get(key) ?? -1;
        // A list item's blocks number their ids from zero too: a paragraph lifted out of
        // the list is not the document block of another kind that shares its id.
        if (before.content?.[originalIndex]?.type !== node.type) originalIndex = -1;
      }
      // Ids count within each level: a lifted item's paragraph can share its list's id.
      const owner = before.content?.[originalIndex];
      if (owner && blockLevel(owner.type) !== blockLevel(node.type)) originalIndex = -1;
    }
    if (originalIndex < 0 && sameOwner) originalIndex = baseline.content?.indexOf(node) ?? -1;
    let owner = sameOwner ? (baseline.content?.[originalIndex] ?? {}) : {};
    // Only a second live fragment of the very same range is a new plain item.
    // A draft omits all labels, including the first fragment's.
    if (
      before &&
      splitOrigins &&
      originalIndex >= 0 &&
      splitOrigins.indexOf(originalIndex) < index &&
      owner.attrs?.sourceMeta?.itemSource !== undefined &&
      node.attrs?.sourceMeta?.itemSource === undefined
    ) {
      const { itemSource: _source, itemLabel: _label, ...meta } = owner.attrs.sourceMeta;
      owner = { ...owner, attrs: { ...owner.attrs, sourceMeta: meta } };
    }
    const rebound = rebindVisualTypingContent(
      node,
      owner,
      before ? (before.content?.[originalIndex] ?? {}) : undefined,
    );
    if (!rebound) return null;
    if (rebound === node) continue;
    children ??= content.content!.slice();
    children[index] = rebound;
  }
  if (!changedAttrs && !children) return content;
  return {
    ...content,
    ...(changedAttrs ? { attrs } : {}),
    ...(children ? { content: children } : {}),
  };
}

/** `attrs` with each one still as `stale` had it taken from `fresh`. */
function repairedAttrs(
  attrs: Record<string, unknown> | undefined,
  stale: Record<string, unknown> | undefined,
  fresh: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const result = { ...attrs };
  for (const key of new Set([...Object.keys(stale ?? {}), ...Object.keys(fresh ?? {})])) {
    if (JSON.stringify(result[key]) !== JSON.stringify(stale?.[key])) continue;
    if (fresh && key in fresh) result[key] = fresh[key];
    else delete result[key];
  }
  return result;
}

/**
 * Carry only changes authored after the canvas baseline into a canonical
 * native projection. Repeated appearances may have changed behind untouched
 * canvas blocks; those are not requests to revert the native source. With `lagging`, the canvas
 * is known to be behind `native` by an accepted repair not yet applied to it.
 */
export function reconcileVisualPendingContent(
  content: JSONContent,
  before: JSONContent,
  native: JSONContent,
  lagging = false,
): JSONContent | null {
  const original = before.content ?? [];
  const current = native.content ?? [];
  if (original.length !== current.length) return null;
  let owners: Map<string, number> | undefined;
  let children: JSONContent[] | undefined;
  const proposed = content.content ?? [];
  for (let index = 0; index < proposed.length; index++) {
    const node = proposed[index]!;
    const id = node.attrs?.sourceId;
    let at = index;
    if (node !== original[at] && typeof id === "string" && original[at]?.attrs?.sourceId !== id) {
      if (!owners) {
        owners = new Map();
        original.forEach((item, position) => {
          const owner = item.attrs?.sourceId;
          if (typeof owner === "string") owners!.set(owner, position);
        });
      }
      at = owners.get(id) ?? -1;
    } else if (
      node !== original[at] &&
      typeof id !== "string" &&
      original.length !== proposed.length
    ) {
      at = original.indexOf(node);
    }
    const previous = original[at];
    if (!previous) continue;
    const canonical = current[at]!;
    const unchanged =
      node === previous || latexVisualNodeSignature(node) === latexVisualNodeSignature(previous);
    if (!unchanged) {
      // Live spacing the source prints alike (a second space typed) is still the canvas's.
      if (latexVisualPrintsAlike(previous, canonical)) continue;
      // A canvas behind its accepted projection differs from it only by that projection's attrs:
      // the edited block takes them where the edit left them as they were.
      if (
        !lagging ||
        latexVisualNodeSignature({ ...previous, attrs: canonical.attrs }) !==
          latexVisualNodeSignature(canonical)
      )
        return null;
      children ??= proposed.slice();
      children[index] = {
        ...node,
        attrs: repairedAttrs(node.attrs, previous.attrs, canonical.attrs),
      };
      continue;
    }
    if (node === canonical) continue;
    children ??= proposed.slice();
    children[index] = canonical;
  }
  return children ? { ...content, content: children } : content;
}

interface TypingDraft {
  baseSource: string;
  content: JSONContent;
}
const keyFor = (key: string) => `scient:latex-visual-draft:typing:${key}`;

export function readTypingDraft(key: string): TypingDraft | null {
  try {
    return parseTypingDraft(localStorage.getItem(keyFor(key)) ?? "null");
  } catch {
    return null;
  }
}

// Only the synchronous fallback and startup import need a single string.
// Keep small snapshots readable by older versions. Web Storage preserves
// byte-valued code units, so compressed data needs no base64 expansion.
const compressed = "deflate-v1:";
const maxDecodedBytes = 32 * 1024 * 1024;
const digest = (data: Uint8Array) => strFromU8(sha256(data), true);

export function storedTypingSnapshot(raw: string, purpose: "live" | "parked" = "live"): string {
  if (raw.length < (purpose === "parked" ? 8192 : 2 * 1024 * 1024)) return raw;
  const data = strToU8(raw);
  if (data.length > maxDecodedBytes) return raw;
  const packed = deflateSync(data, { level: 1 });
  return packed.length + 64 < raw.length
    ? compressed + data.length + ":" + digest(data) + strFromU8(packed, true)
    : raw;
}

function unpack(stored: string): string {
  if (!stored.startsWith(compressed)) return stored;
  const start = stored.indexOf(":", compressed.length) + 1;
  const size = Number(stored.slice(compressed.length, start - 1));
  if (!start || !Number.isSafeInteger(size) || size <= 0 || size > maxDecodedBytes)
    throw new Error("Invalid typing snapshot size.");
  const data = inflateSync(strToU8(stored.slice(start + 32), true), { out: new Uint8Array(size) });
  if (size !== data.length || digest(data) !== stored.slice(start, start + 32))
    throw new Error("Damaged typing snapshot.");
  return strFromU8(data);
}

/** Decode one stored snapshot; null when it is not a usable one. */
export function parseTypingDraft(stored: string): TypingDraft | null {
  try {
    const value: unknown = JSON.parse(unpack(stored));
    if (
      !value ||
      typeof value !== "object" ||
      !("baseSource" in value) ||
      typeof value.baseSource !== "string" ||
      !("content" in value) ||
      !value.content ||
      typeof value.content !== "object" ||
      !("type" in value.content) ||
      value.content.type !== "doc"
    )
      return null;
    return { baseSource: value.baseSource, content: value.content as JSONContent };
  } catch {
    return null;
  }
}

export function typingSnapshot(
  baseSource: string,
  doc: DocumentNode,
  purpose: "live" | "parked" = "live",
): string {
  return storedTypingSnapshot(
    `{"baseSource":${JSON.stringify(baseSource)},"content":${serializedVisualDocument(doc)}}`,
    purpose,
  );
}

/**
 * Used after paint or on exit, never on the ordinary input path. Returns the
 * identity of the snapshot it stored, so the writer can later remove exactly
 * that version; null when nothing was stored.
 */
export function retainTypingDraft(
  key: string,
  baseSource: string,
  doc: DocumentNode,
  previousIdentity: string | null = null,
): string | null {
  try {
    const stored = typingSnapshot(baseSource, doc);
    const occupant = localStorage.getItem(keyFor(key));
    if (occupant !== null && occupant !== previousIdentity && occupant !== stored) {
      // Another window may own the only durable copy of this writing.
      window.dispatchEvent(new CustomEvent("scient-latex-recovery-error", { detail: key }));
      return null;
    }
    localStorage.setItem(keyFor(key), stored);
    return stored;
  } catch {
    window.dispatchEvent(new CustomEvent("scient-latex-recovery-error", { detail: key }));
    return null;
  }
}

/** The stored snapshot exactly as written; identifies one version of it. */
export function typingDraftIdentity(key: string): string | null {
  try {
    return localStorage.getItem(keyFor(key));
  } catch {
    return null;
  }
}

/** Remove the snapshot only if it is still the version the caller saw. */
export function discardTypingDraft(key: string, identity: string): boolean {
  try {
    if (localStorage.getItem(keyFor(key)) !== identity) return false;
    localStorage.removeItem(keyFor(key));
    return true;
  } catch {
    window.dispatchEvent(new CustomEvent("scient-latex-recovery-error", { detail: key }));
    return false;
  }
}

export function clearTypingDraft(key: string): void {
  try {
    localStorage.removeItem(keyFor(key));
  } catch {
    /* The live editor and normal source recovery remain available. */
  }
}
