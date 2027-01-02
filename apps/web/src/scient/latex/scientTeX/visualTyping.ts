import { diffArrays } from "diff";
import { sha256 } from "@noble/hashes/sha2";
import { deflateSync, inflateSync, strFromU8, strToU8 } from "fflate";
import type { LatexBlockOrigins } from "@scientfactory/scientex/latexBlockOrigins";
import {
  applyLatexVisualDocumentChange,
  latexVisualNodeSignature,
  projectLatexVisualDocument,
  type LatexVisualDocument,
} from "../latexVisualDocument";

type JSONContent = LatexVisualDocument["content"];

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

/** A recovered split must identify each original list item unambiguously. */
function listItemOrigins(content: JSONContent, before: JSONContent): number[] | null {
  const proposed = content.content ?? [];
  const original = before.content ?? [];
  const groups = new Map<number, { items: JSONContent[]; indexes: number[] }>();
  const result: number[] = [];
  for (const [index, item] of proposed.entries()) {
    const hint = visualNodeOrigin(item);
    if (typeof hint !== "number" || !Number.isSafeInteger(hint)) return null;
    let group = groups.get(hint);
    if (!group) {
      group = { items: [], indexes: [] };
      groups.set(hint, group);
    }
    group.items.push(item);
    group.indexes.push(index);
  }
  const used = new Set<number>();
  for (const [hint, group] of groups) {
    let owner = -1;
    // A draft stores no item markers: an item moved whole is its origin's when its
    // content still reads the same.
    if (group.items.length === 1) {
      const body = (item: JSONContent) =>
        latexVisualNodeSignature({ type: item.type!, content: item.content ?? [] });
      const hinted = original.findIndex((item) => visualNodeOrigin(item) === hint);
      if (hinted >= 0 && body(original[hinted]!) === body(group.items[0]!)) owner = hinted;
    }
    if (owner === -1)
      for (const [index, item] of original.entries()) {
        if (!matchesItemFragments(item, group.items)) continue;
        if (owner !== -1) return null;
        owner = index;
      }
    if (owner === -1 || used.has(owner)) return null;
    used.add(owner);
    for (const index of group.indexes) result[index] = owner;
  }
  return result;
}

function detachedTableSourceMeta(node: JSONContent) {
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

const emptyParagraph = (node: JSONContent) => node.type === "paragraph" && !node.content?.length;

/** A block as a draft stores it: its content, without the source its parse gave it. */
const draftKeys = new WeakMap<JSONContent, string>();
function draftKey(node: JSONContent): string {
  let key = draftKeys.get(node);
  if (key === undefined) {
    const stored = JSON.stringify(node, (name, value) => {
      if (name !== "attrs" || !value || typeof value !== "object") return value;
      const { sourceId: _id, sourceMeta: _meta, ...rest } = value as Record<string, unknown>;
      return rest;
    });
    key = latexVisualNodeSignature(JSON.parse(stored));
    draftKeys.set(node, key);
  }
  return key;
}

/** How a retained draft's blocks were paired with its source's, one way of choosing. */
interface DraftAlignment {
  readonly last: boolean;
  /** Each empty draft paragraph paired: true with an equal one, such as `\par`; false with a block it emptied. */
  readonly empties: Map<JSONContent, boolean>;
  /** For each rebound container, its blocks' origins as `latexBlockOrigins` gives them. */
  readonly origins: Map<JSONContent, LatexBlockOrigins>;
  /** Blocks left unpaired on either side. */
  unpaired: number;
}

/**
 * Each draft child's baseline index by content, -1 if new: equal blocks, then one of the same kind
 * between them (an edit). Undefined: by position, no paragraph here. Null: by position, too
 * changed to align, so no origins. A draft has no ids: an insert shifts every later block.
 */
function draftPairs(
  proposed: readonly JSONContent[],
  original: readonly JSONContent[],
  alignment: DraftAlignment,
): number[] | null | undefined {
  if (![...proposed, ...original].some((node) => node.type === "paragraph")) return undefined;
  const flip = <T>(items: readonly T[]) => (alignment.last ? items.toReversed() : items);
  const draft = flip(proposed);
  const was = flip(original);
  const changes = diffArrays(was.map(draftKey), draft.map(draftKey), { maxEditLength: 1024 });
  if (!changes) {
    // Too changed to align: by position, and every empty paragraph shown must be written back.
    for (const node of draft) if (emptyParagraph(node)) alignment.empties.set(node, true);
    return null;
  }
  const pairs = draft.map(() => -1);
  let oldIndex = 0;
  let newIndex = 0;
  for (const { added, removed, count } of changes) {
    if (added) newIndex += count;
    else if (removed) oldIndex += count;
    else for (let i = 0; i < count; i++) pairs[newIndex++] = oldIndex++;
  }
  const kind = (node: JSONContent) => blockLevel(node.type) || node.type;
  // Each unpaired block takes the next one of its kind before the next equal pair.
  const ends: number[] = [];
  let end = was.length;
  for (let index = pairs.length - 1; index >= 0; index--) {
    ends[index] = end;
    if (pairs[index]! >= 0) end = pairs[index]!;
  }
  let from = 0;
  for (const [index, node] of draft.entries()) {
    const equal = pairs[index]! >= 0;
    if (equal) from = pairs[index]! + 1;
    else
      for (let at = from; at < ends[index]!; at++)
        if (kind(was[at]!) === kind(node)) {
          pairs[index] = at;
          from = at + 1;
          break;
        }
    if (pairs[index]! >= 0 && emptyParagraph(node)) alignment.empties.set(node, equal);
  }
  const matched = pairs.filter((origin) => origin >= 0).length;
  alignment.unpaired += draft.length + was.length - 2 * matched;
  return alignment.last
    ? pairs.map((origin) => (origin < 0 ? -1 : was.length - 1 - origin)).toReversed()
    : pairs;
}

/** The writer can treat empty paragraphs as no source. Check each surviving break
 * against the written blocks, excluding only paragraphs the draft actually emptied. */
function keepsParagraphs(
  draft: JSONContent,
  read: JSONContent,
  empties: DraftAlignment["empties"],
): boolean {
  if (draft.type !== read.type) return false;
  if (draft.type === "paragraph" || draft.type === "heading") return true;
  const children = draft.content ?? [];
  const written = read.content ?? [];
  if (
    children.some((child) => child.type === "text") ||
    written.some((child) => child.type === "text")
  )
    return true;
  let at = 0;
  for (const child of children) {
    if (empties.get(child) === false) continue;
    const found = written[at++];
    if (
      !found ||
      emptyParagraph(child) !== emptyParagraph(found) ||
      !keepsParagraphs(child, found, empties)
    )
      return false;
  }
  return at === written.length;
}

/**
 * A typing draft written over its base source, or null to keep it. Blocks pair by content, never
 * by stored ids. Keep the draft for copying if equally good pairings disagree on the bytes.
 * Written only if it reads back with every block and authored empty paragraph in place.
 */
export function recoveredTypingSource(
  content: JSONContent,
  source: string,
  projection: LatexVisualDocument,
): { readonly content: JSONContent; readonly source: string } | null {
  const align = (last: boolean) => {
    const alignment: DraftAlignment = { last, empties: new Map(), origins: new Map(), unpaired: 0 };
    const rebound = reboundContent(content, projection.content, alignment);
    return rebound && { rebound, alignment };
  };
  const early = align(false);
  const late = early && align(true);
  if (!early || !late) return null;
  const { unpaired } = early.alignment;
  const chosen =
    unpaired === late.alignment.unpaired
      ? [early, late]
      : [unpaired < late.alignment.unpaired ? early : late];
  let sourceBytes: string | undefined;
  for (const { rebound, alignment } of chosen) {
    const written = applyLatexVisualDocumentChange(source, projection, rebound, {
      origins: alignment.origins.get(rebound) ?? null,
    })?.source;
    if (written == null || (sourceBytes !== undefined && written !== sourceBytes)) return null;
    sourceBytes = written;
  }
  if (sourceBytes === undefined) return null;
  const read = projectLatexVisualDocument(sourceBytes).content;
  return chosen.every(({ alignment }) => keepsParagraphs(content, read, alignment.empties))
    ? { content: chosen[0]!.rebound, source: sourceBytes }
    : null;
}

function reboundContent(
  content: JSONContent,
  baseline: JSONContent,
  draft: DraftAlignment,
): JSONContent | null {
  if (content === baseline) return content;
  const list = content.type === "bulletList" || content.type === "orderedList";
  const baselineList = baseline.type === "bulletList" || baseline.type === "orderedList";
  // Recovered items bind by position unless split or moved.
  const moved = content.content?.some((item, index) => {
    const origin = visualNodeOrigin(item);
    return (
      typeof origin === "number" &&
      origin !== visualNodeOrigin(baseline.content?.[index] ?? {}) &&
      (baseline.content ?? []).some((original) => visualNodeOrigin(original) === origin)
    );
  });
  const splitOrigins =
    list && baselineList && (moved || content.content?.length !== baseline.content?.length)
      ? listItemOrigins(content, baseline)
      : undefined;
  if (splitOrigins === null) return null;
  const detachedTable =
    content.type === "latexRichPreview" &&
    content.attrs?.kind === "table" &&
    content.attrs.sourceId == null;
  const sameOwner =
    (content.type === baseline.type || (list && baselineList)) &&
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
  const paired =
    sameOwner && !splitOrigins
      ? draftPairs(content.content ?? [], baseline.content ?? [], draft)
      : undefined;
  for (const [index, node] of (content.content ?? []).entries()) {
    let originalIndex = splitOrigins?.[index] ?? paired?.[index] ?? index;
    if (originalIndex < 0 && sameOwner) originalIndex = baseline.content?.indexOf(node) ?? -1;
    const owner = sameOwner ? (baseline.content?.[originalIndex] ?? {}) : {};
    const rebound = reboundContent(node, owner, draft);
    if (!rebound) return null;
    if (rebound === node) continue;
    children ??= content.content!.slice();
    children[index] = rebound;
  }
  const result =
    !changedAttrs && !children
      ? content
      : {
          ...content,
          ...(changedAttrs ? { attrs } : {}),
          ...(children ? { content: children } : {}),
        };
  // A container's blocks' origins, as a live edit gives them: `at` a block unchanged, `place` the
  // one it stands for. A split list item has none: its parts share one. Nor has an unaligned run.
  if (
    sameOwner &&
    !splitOrigins &&
    paired !== null &&
    !["paragraph", "heading"].includes(content.type ?? "") &&
    !content.content?.some((node) => node.type === "text")
  ) {
    const at: (number | null)[] = [];
    const place: (number | null)[] = [];
    const inner: (LatexBlockOrigins | null)[] = [];
    for (const [index, node] of (content.content ?? []).entries()) {
      const origin = paired?.[index] ?? index;
      const was = baseline.content?.[origin];
      at.push(was && draftKey(node) === draftKey(was) ? origin : null);
      place.push(was ? origin : null);
      inner.push((was && draft.origins.get(result.content![index]!)) ?? null);
    }
    draft.origins.set(result, { at, place, inner });
  }
  return result;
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
