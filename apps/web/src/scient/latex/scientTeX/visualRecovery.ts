import { heldKeys, recordGesture, retireHeldKey, type HeldKey } from "../equationCheckpoint";
import type { MarkdownPersistenceLease } from "../../markdownEditor/persistence/markdownPersistenceRegistry";
import { projectLatexVisualDocument } from "../latexVisualDocument";
import {
  assembledRevision,
  adoptPersistedVisualDraft,
  checkpointVisualDraft,
  flushVisualDraft,
  flushVisualDraftForSource,
  holdPersistedVisualDraft,
  isProjectDraft,
  type ProjectDraft,
  type VisualCheckpoint,
  readStartupVisualDraft,
  readPersistedVisualDraft,
  releasePersistedVisualDraft,
  removePersistedVisualDraft,
  storeVisualDraftInFreeSlot,
  visualDraftMatchesSource,
} from "./visualDrafts";
import {
  discardTypingDraft,
  parseTypingDraft,
  readTypingDraft,
  typingDraftIdentity,
  recoveredTypingSource,
} from "./visualTyping";

type TypingDraft = NonNullable<ReturnType<typeof readTypingDraft>>;

/**
 * Unsaved work found when a document opened, waiting for the user's choice.
 *
 * It is normally parked in its own list, apart from the live draft slots, so
 * writing can continue without replacing it. When it cannot be parked it stays
 * in its live slot and the editor is kept read-only until the user chooses.
 */
export interface LatexVisualRecovery {
  readonly origin: "source" | "typing";
  /** The recovered document source; null when recovered writing cannot be converted to source. */
  readonly source: string | null;
  /** What the user can read or copy: the source, or the text of unconverted writing. */
  readonly text: string;
  /** The file revision the work was based on; null when only its base source is known. */
  readonly baseRevision: string | null;
  /** True when the work is in the parked list; false when it is still in its live slot. */
  readonly parked: boolean;
  /** Identifies this exact stored record, so later actions act on it only. */
  readonly identity: string;
  readonly project?: boolean;
}

export interface ProjectRecovery {
  readonly checkpoint: (snapshot: { id: string; source: string }) => VisualCheckpoint | null;
  readonly paths?: readonly string[];
  /** Match the open files themselves, even when an include hides a change. */
  readonly matches: (draft: ProjectDraft) => boolean;
  readonly compare: (draft: ProjectDraft) => string | null;
}

interface ParkedEntry {
  readonly project?: ProjectDraft;
  readonly origin: "source" | "typing";
  readonly source: string | null;
  readonly text: string;
  readonly baseRevision: string | null;
  /**
   * The original typing snapshot, kept whole when the writing is offered as
   * extracted text, so the stored copy never depends on that extraction.
   */
  readonly snapshot: string | null;
}

export interface RecoveryDifference {
  /** 1-based line in the current file where the difference starts. */
  readonly line: number;
  readonly current: readonly string[];
  readonly recovered: readonly string[];
}

// Node attributes that hold what a person wrote or typed into a field.
const WRITING_ATTRIBUTES = [
  "title",
  "author",
  "date",
  "body",
  "tex",
  "numberingSource",
  "caption",
  "label",
  "referenceLabel",
  "argument",
  "text",
  "items",
  "rows",
  "path",
  "widestLabel",
  "figureWidth",
  "figurePlacement",
  "descriptionLeftMargin",
];
// Keys inside those values that identify or configure rather than hold writing.
const STRUCTURAL_KEY = /(?:^|[a-z])(?:id|ids|kind|type|mode|level|meta)$/iu;

function writtenStrings(value: unknown, into: string[]): void {
  if (typeof value === "string") {
    if (value.trim()) into.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) writtenStrings(item, into);
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value))
      if (!STRUCTURAL_KEY.test(key)) writtenStrings(item, into);
  }
}

const typeOf = (node: unknown): string =>
  node && typeof node === "object" && typeof (node as { type?: unknown }).type === "string"
    ? (node as { type: string }).type
    : "";

const isInline = (node: unknown): boolean =>
  (!!node && typeof node === "object" && typeof (node as { text?: unknown }).text === "string") ||
  /inline|hardBreak/iu.test(typeOf(node));

function nodeText(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const { text, attrs, content } = node as Record<string, unknown>;
  if (typeof text === "string") return text;
  const type = typeOf(node);
  if (type === "hardBreak") return "\n";
  const values = attrs && typeof attrs === "object" ? (attrs as Record<string, unknown>) : {};
  // Raw blocks and inline commands are their source; their other attributes are presentation.
  if (/rawBlock|inlineCommand/iu.test(type) && typeof values.raw === "string" && values.raw.trim())
    return values.raw;
  const children = Array.isArray(content) ? content : [];
  // Inline runs stay on one line; nested blocks, items and cells stay apart.
  const inner = children
    .map(nodeText)
    .filter((part, index) => part || isInline(children[index]))
    .join(children.every(isInline) ? "" : "\n");
  const written: string[] = [];
  for (const key of WRITING_ATTRIBUTES) {
    // A numbered formula's source already contains the formula.
    if (
      key === "tex" &&
      typeof values.tex === "string" &&
      typeof values.numberingSource === "string" &&
      values.numberingSource.includes(values.tex)
    )
      continue;
    writtenStrings(values[key], written);
  }
  if (written.length === 0 && !inner) writtenStrings(values.raw, written);
  return [inner, ...written].filter(Boolean).join("\n");
}

/**
 * Preserve repeated values, boundaries, and attribute-held writing when extracting recovery text.
 * If content exists but cannot be read, return the snapshot itself rather than silently offering
 * empty recovery.
 */
export function readableSnapshotText(snapshot: unknown): string {
  if (!snapshot || typeof snapshot !== "object") return "";
  const { content } = snapshot as Record<string, unknown>;
  const blocks = Array.isArray(content) ? content.map(nodeText).filter(Boolean) : [];
  if (blocks.length > 0) return blocks.join("\n\n");
  const own = nodeText(snapshot);
  if (own) return own;
  if (content === undefined || (Array.isArray(content) && content.length === 0)) return "";
  try {
    return JSON.stringify(snapshot, null, 2);
  } catch {
    return "";
  }
}

const parkedKey = (key: string) => `scient:latex-visual-draft:recovered:${key}`;

function isParkedEntry(value: unknown): value is ParkedEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    (entry.project === undefined || isProjectDraft(entry.project)) &&
    (entry.origin === "source" || entry.origin === "typing") &&
    (entry.source === null || typeof entry.source === "string") &&
    typeof entry.text === "string" &&
    (entry.baseRevision === null || typeof entry.baseRevision === "string") &&
    (entry.snapshot === null || typeof entry.snapshot === "string")
  );
}

/** Entries are compared by their serialized form, written in one fixed field order. */
const serialize = (entry: ParkedEntry) =>
  JSON.stringify({
    origin: entry.origin,
    source: entry.source,
    text: entry.text,
    baseRevision: entry.baseRevision,
    snapshot: entry.snapshot,
    project: entry.project,
  });

function offered(
  entry: ParkedEntry,
  identity: string,
  parked: boolean,
  project?: ProjectRecovery,
): LatexVisualRecovery {
  // Comparison is optional. Even a projection that can no longer be built
  // must leave the exact physical sources available for View and Copy.
  let source = entry.source;
  if (entry.project) {
    try {
      source = project?.compare(entry.project) ?? null;
    } catch {
      source = null;
    }
  }
  return {
    origin: entry.origin,
    source,
    text:
      source ??
      (entry.project
        ? entry.project.files.map((file) => `% ${file.path}\n${file.source}`).join("\n\n")
        : entry.text),
    baseRevision: entry.baseRevision,
    parked,
    identity,
    ...(entry.project || assembledRevision(entry.baseRevision) ? { project: true } : {}),
  };
}

function readQueue(key: string) {
  try {
    const raw = localStorage.getItem(parkedKey(key));
    const decoded: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(decoded)) return null;
    const records: readonly unknown[] = decoded;
    const entries = records.flatMap((entry, index) =>
      isParkedEntry(entry) ? [{ entry, index, identity: serialize(entry) }] : [],
    );
    return { raw, count: records.length, entries };
  } catch {
    return null;
  }
}

function readParked(key: string) {
  return readQueue(key)?.entries ?? [];
}

/** Slice the values of an already validated JSON array without re-encoding them. */
function parkedRecordText(raw: string): string[] {
  const records: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  // Consume escapes before looking for quotes, including escaped backslashes.
  for (const token of raw.matchAll(/\\.|["{},[\]]/g)) {
    const kind = token[0];
    if (kind === '"') quoted = !quoted;
    if (quoted) continue;
    if (kind === "[" || kind === "{") {
      if (depth === 0) start = token.index + 1;
      depth++;
    } else if (kind === "]" || kind === "}") {
      depth--;
      if (depth === 0) {
        records.push(raw.slice(start, token.index));
        break;
      }
    } else if (kind === "," && depth === 1) {
      records.push(raw.slice(start, token.index));
      start = token.index + 1;
    }
  }
  return records;
}

function writeParked(
  key: string,
  queue: NonNullable<ReturnType<typeof readQueue>>,
  change: { prepend?: string; remove?: readonly (string | undefined)[] },
): boolean {
  try {
    const records = queue.raw === null || queue.count === 0 ? [] : parkedRecordText(queue.raw);
    if (records.length !== queue.count) return false;
    const removed = new Set(
      queue.entries
        .filter(({ identity }) => change.remove?.includes(identity))
        .map(({ index }) => index),
    );
    const remaining = records.filter((_, index) => !removed.has(index));
    if (change.prepend !== undefined) remaining.unshift(change.prepend);
    const value = remaining.length === 0 ? null : `[${remaining.join(",")}]`;
    if (localStorage.getItem(parkedKey(key)) !== queue.raw) return false;
    if (value === null) localStorage.removeItem(parkedKey(key));
    else localStorage.setItem(parkedKey(key), value);
    return localStorage.getItem(parkedKey(key)) === value;
  } catch {
    return false;
  }
}

/** Newest first. False when the entry could not be stored, so its original must be kept. */
function park(key: string, entry: ParkedEntry): boolean {
  const identity = serialize(entry);
  const queue = readQueue(key);
  if (!queue) return false;
  const existing = queue.entries;
  // The same recovered source is offered once, whatever revision each copy was based on.
  if (
    existing.some(
      (item) =>
        item.identity === identity || (entry.source !== null && item.entry.source === entry.source),
    )
  )
    return true;
  return writeParked(key, queue, { prepend: identity });
}

/** A typing snapshot holds editor content over an older source; recover it as source when possible. */
function typingEntry(draft: TypingDraft, snapshot: string): ParkedEntry {
  let source: string | null = null;
  try {
    const projection = projectLatexVisualDocument(draft.baseSource);
    source = recoveredTypingSource(draft.content, draft.baseSource, projection)?.source ?? null;
  } catch {
    source = null;
  }
  return {
    origin: "typing",
    source,
    text: source ?? readableSnapshotText(draft.content),
    baseRevision: null,
    snapshot: source === null ? snapshot : null,
  };
}

/** Move a transactional input checkpoint into the established recovery list. */
export function parkVisualTypingSnapshot(key: string, snapshot: string): boolean {
  const draft = parseTypingDraft(snapshot);
  return draft !== null && park(key, typingEntry(draft, snapshot));
}

// Identities of work still in a live slot are prefixed, so they never collide with parked ones.
const LIVE_SOURCE = "live-source:";
const LIVE_TYPING = "live-typing:";
const LIVE_FIELD = "live-field:";
const liveField = (identity: string) =>
  JSON.parse(identity.slice(LIVE_FIELD.length)) as { slot: string; record: string };
// Work that could be stored nowhere and is held by the editor that offers it.
const UNSTORED = "unstored:";

/**
 * Reinstall typing only over its exact base; otherwise park before conditional removal and ask
 * explicitly. If parking fails, keep the live draft and editor read-only. Ignore this window's
 * unwritten live checkpoint; it still belongs to the active session.
 */
export function readStartupRecovery(
  key: string,
  current: { readonly source: string; readonly project?: ProjectRecovery | undefined },
): {
  readonly typing: TypingDraft | null;
  /** The stored snapshot `typing` was read from, so the editor that puts it back owns exactly it. */
  readonly typingIdentity: string | null;
  readonly recovery: LatexVisualRecovery | null;
} {
  const fields = parkVisualFieldDrafts(key, true, current.project);
  // Read once: the identity and the content must be the same stored version.
  const stored = typingDraftIdentity(key);
  const typing = stored === null ? null : parseTypingDraft(stored);
  const reinstall = typing?.baseSource === current.source ? typing : null;
  let unparkedTyping: LatexVisualRecovery | null = null;
  let unparkedSource: LatexVisualRecovery | null = null;
  if (typing && !reinstall && stored !== null) {
    const identity = stored;
    const entry = typingEntry(typing, identity);
    // A snapshot that converts to what the editor already shows is left alone.
    if (entry.source !== current.source) {
      if (park(key, entry)) discardTypingDraft(key, identity);
      else unparkedTyping = offered(entry, LIVE_TYPING + identity, false);
    }
  }
  const incoming = {
    source: current.source,
    matchesProject: current.project?.matches,
    projectPaths: current.project?.paths,
  };
  const draft = readStartupVisualDraft(key, incoming);
  const accepted = draft && visualDraftMatchesSource(draft, incoming);
  if (draft && accepted) adoptPersistedVisualDraft(key, current.source, draft);
  if (draft && !accepted) {
    const entry: ParkedEntry = {
      origin: "source",
      source: draft.source,
      text: draft.source ?? "",
      ...(draft.source === null ? { project: draft } : {}),
      baseRevision: draft.baseRevision,
      snapshot: null,
    };
    if (park(key, entry)) {
      if (removePersistedVisualDraft(key, draft)) flushVisualDraftForSource(key, incoming);
    } else {
      // Offered from its slot, which this window's checkpoints must not replace.
      holdPersistedVisualDraft(key, draft);
      unparkedSource = offered(entry, LIVE_SOURCE + JSON.stringify(draft), false, current.project);
    }
  }
  // The source slot is resolved first: applying other work checkpoints into it.
  const unparked = unparkedSource ?? unparkedTyping ?? (fields?.parked === false ? fields : null);
  // Nothing is reinstalled while work waits in a live slot: typing would replace it.
  return unparked
    ? { typing: null, typingIdentity: null, recovery: unparked }
    : {
        typing: reinstall,
        typingIdentity: reinstall ? stored : null,
        recovery: readStoredRecovery(key, current.project),
      };
}

/** Saved field positions may belong to an older projection. Offer exact input
 * for review instead of silently installing it into a different object. */
export function parkVisualFieldDrafts(
  key: string,
  retire = false,
  project?: ProjectRecovery,
): LatexVisualRecovery | null {
  const prefix = `scient.latex.field:${key}:`;
  const slots: string[] = [];
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const slot = localStorage.key(index);
      if (slot?.startsWith(prefix)) slots.push(slot);
    }
    for (const slot of slots) {
      const record = localStorage.getItem(slot);
      if (record === null) continue;
      let value: unknown;
      try {
        value = JSON.parse(record);
      } catch {
        continue;
      }
      if (
        !value ||
        typeof value !== "object" ||
        !("text" in value) ||
        typeof value.text !== "string" ||
        !("base" in value) ||
        typeof value.base !== "string" ||
        value.text === value.base
      )
        continue;
      const entry: ParkedEntry = {
        origin: "typing",
        source: null,
        text: value.text,
        baseRevision: null,
        snapshot: JSON.stringify({ kind: "field-input", slot, record }),
      };
      if (!park(key, entry)) {
        window.dispatchEvent(new CustomEvent("scient-latex-recovery-error", { detail: key }));
        return offered(entry, LIVE_FIELD + JSON.stringify({ slot, record }), false);
      }
      // Transfer the exact version only after the recovery copy has landed.
      if (retire && localStorage.getItem(slot) === record) localStorage.removeItem(slot);
    }
  } catch {
    window.dispatchEvent(new CustomEvent("scient-latex-recovery-error", { detail: key }));
  }
  return readStoredRecovery(key, project);
}

/**
 * A typing snapshot that could not be put back into the editor. It is parked,
 * as source when it converts and as readable text when it does not, so ordinary
 * editing cannot clear the only copy of it.
 */
export function parkUninstalledTypingDraft(
  key: string,
  // The snapshot the editor read and tried to put back. Storage may hold
  // another view's newer one by now; that one is not this editor's to move.
  captured?: { readonly draft: TypingDraft; readonly identity: string },
  project?: ProjectRecovery,
): LatexVisualRecovery | null {
  const typing = captured?.draft ?? readTypingDraft(key);
  const identity = captured?.identity ?? typingDraftIdentity(key);
  if (!typing || identity === null) return readStoredRecovery(key, project);
  const entry = typingEntry(typing, identity);
  if (!park(key, entry)) {
    if (typingDraftIdentity(key) === identity) return offered(entry, LIVE_TYPING + identity, false);
    // Its stored copy is gone: offered from the editor's memory, and the user
    // is told this document's recovery copy could not be stored.
    window.dispatchEvent(new CustomEvent("scient-latex-recovery-error", { detail: key }));
    return offered(entry, UNSTORED + serialize(entry), false);
  }
  discardTypingDraft(key, identity);
  return readStoredRecovery(key, project);
}

/**
 * Source the editor produced but could not publish before the file changed
 * underneath it. It is parked like work found on opening; when it cannot be
 * parked it is written to the live source slot and offered from there.
 */
export function parkUnpublishedSource(
  key: string,
  source: string,
  baseRevision: string,
  project?: ProjectRecovery,
): LatexVisualRecovery | null {
  const entry: ParkedEntry = {
    origin: "source",
    source,
    text: source,
    baseRevision,
    snapshot: null,
  };
  if (park(key, entry)) return readStoredRecovery(key, project);
  // The live slot is used only when it is free: a different record there may
  // be the only copy of other unsaved work.
  const draft = { source, baseRevision };
  if (storeVisualDraftInFreeSlot(key, draft)) {
    holdPersistedVisualDraft(key, draft);
    return offered(entry, LIVE_SOURCE + JSON.stringify(draft), false);
  }
  // Nowhere to store it. It is offered from the editor's memory, and the user
  // is told that this document's recovery copy could not be stored. Whatever
  // occupies the slot is someone's unsaved work: this window's checkpoints,
  // including the one written when this offer is applied, stay out of it.
  const occupant = readPersistedVisualDraft(key);
  if (occupant) holdPersistedVisualDraft(key, occupant);
  window.dispatchEvent(new CustomEvent("scient-latex-recovery-error", { detail: key }));
  return offered(entry, UNSTORED + source, false);
}

/**
 * Raw input has not become document source. Keep its exact text for View/Copy,
 * replacing only this interaction's preceding record after the new one lands.
 */
export function parkUnappliedInput(
  key: string,
  text: string,
  interactionId: string,
  previous: LatexVisualRecovery | null,
  sequence?: number,
): LatexVisualRecovery {
  return parkUnconvertedInput(
    key,
    text,
    JSON.stringify({ kind: "raw-input", interactionId, sequence }),
    previous,
  );
}

/** Keep the full refused input apart from live draft slots, even when another window owns them. */
export function parkUnconvertedInput(
  key: string,
  text: string,
  snapshot: string,
  previous?: LatexVisualRecovery | null,
): LatexVisualRecovery {
  const entry: ParkedEntry = { origin: "typing", source: null, text, baseRevision: null, snapshot };
  const identity = serialize(entry);
  const queue = readQueue(key);
  if (
    !queue ||
    !writeParked(key, queue, { prepend: identity, remove: [identity, previous?.identity] })
  ) {
    window.dispatchEvent(new CustomEvent("scient-latex-recovery-error", { detail: key }));
    return offered(entry, UNSTORED + identity, false);
  }
  return offered(entry, identity, true);
}

/** The parked unsaved work to offer for this document, newest first. */
export function readStoredRecovery(
  key: string,
  project?: ProjectRecovery,
): LatexVisualRecovery | null {
  const first = readParked(key)[0];
  return first ? offered(first.entry, first.identity, true, project) : null;
}

/** Work that could be stored nowhere: it exists only while its editor stays open. */
export function isRecoveryUnstored(recovery: LatexVisualRecovery): boolean {
  return recovery.identity.startsWith(UNSTORED);
}

/** Whether storage still holds exactly the record this recovery was read from. */
export function isRecoveryStored(key: string, recovery: LatexVisualRecovery): boolean {
  if (recovery.parked) return readParked(key).some((item) => item.identity === recovery.identity);
  // Held by the editor showing it; there is no stored record to have changed.
  if (recovery.identity.startsWith(UNSTORED)) return true;
  if (recovery.identity.startsWith(LIVE_TYPING))
    return typingDraftIdentity(key) === recovery.identity.slice(LIVE_TYPING.length);
  if (recovery.identity.startsWith(LIVE_FIELD)) {
    const field = liveField(recovery.identity);
    try {
      return localStorage.getItem(field.slot) === field.record;
    } catch {
      return false;
    }
  }
  const persisted = readPersistedVisualDraft(key);
  return (
    persisted !== null && JSON.stringify(persisted) === recovery.identity.slice(LIVE_SOURCE.length)
  );
}

/** Remove one recovered record, and only that one. False when it could not be removed. */
export function removeRecovery(key: string, recovery: LatexVisualRecovery): boolean {
  if (recovery.identity.startsWith(LIVE_FIELD)) {
    const field = liveField(recovery.identity);
    try {
      if (localStorage.getItem(field.slot) === field.record) localStorage.removeItem(field.slot);
      return true;
    } catch {
      return false;
    }
  }
  if (recovery.parked) {
    const queue = readQueue(key);
    if (!queue) return false;
    if (!queue.entries.some(({ identity }) => identity === recovery.identity)) return true;
    return writeParked(key, queue, { remove: [recovery.identity] });
  }
  if (recovery.identity.startsWith(UNSTORED)) return true;
  if (recovery.identity.startsWith(LIVE_TYPING))
    return discardTypingDraft(key, recovery.identity.slice(LIVE_TYPING.length));
  const persisted = readPersistedVisualDraft(key);
  if (!persisted || JSON.stringify(persisted) !== recovery.identity.slice(LIVE_SOURCE.length))
    return false;
  return removePersistedVisualDraft(key, persisted);
}

/**
 * After the host accepted recovered work as the document's source: keep it as
 * the live draft until its save is acknowledged, then drop the offered record.
 * False when the offered record is still the only stored copy and so stays.
 */
export function journalAppliedRecovery(
  key: string,
  recovery: LatexVisualRecovery & { readonly source: string },
  replaced: { readonly source: string; readonly revision: string },
): boolean {
  const inSourceSlot = !recovery.parked && recovery.identity.startsWith(LIVE_SOURCE);
  if (inSourceSlot) {
    if (recovery.baseRevision !== null)
      adoptPersistedVisualDraft(key, recovery.source, {
        source: recovery.source,
        baseRevision: recovery.baseRevision,
      });
    releasePersistedVisualDraft(key);
  }
  checkpointVisualDraft(key, recovery.source, replaced.revision);
  const written = flushVisualDraft(key);
  // The source slot now holds the applied work as the live draft, or still the
  // same recovered source. Either way it is the journal and must not be removed
  // through the offered record, even when the two are identical.
  if (inSourceSlot) return true;
  // Unstored work has no record to keep: the host now holds it as its source.
  if (recovery.identity.startsWith(UNSTORED)) return true;
  return written && removeRecovery(key, recovery);
}

/**
 * Checked at the moment the user applies a recovery. The document must take a
 * whole-source replacement in one revision-checked save, and the file must be
 * the one the user compared against.
 */
export function canApplyRecovery(
  recovery: LatexVisualRecovery,
  comparedSource: string,
  file: { readonly source: string; readonly singleFile: boolean },
): boolean {
  return (
    !recovery.project &&
    file.singleFile &&
    recovery.source !== null &&
    comparedSource === file.source
  );
}

const MAX_COMPARED_CELLS = 250_000;

/** Line differences between the current file and the recovered source, for display. */
export function compareRecoveredSource(current: string, recovered: string): RecoveryDifference[] {
  const a = current.split("\n");
  const b = recovered.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const left = a.slice(start, endA);
  const right = b.slice(start, endB);
  if (left.length === 0 && right.length === 0) return [];
  if (left.length * right.length > MAX_COMPARED_CELLS)
    return [{ line: start + 1, current: left, recovered: right }];

  // Longest common subsequence of the differing middle.
  const width = right.length + 1;
  const table = new Uint32Array((left.length + 1) * width);
  for (let i = left.length - 1; i >= 0; i--)
    for (let j = right.length - 1; j >= 0; j--)
      table[i * width + j] =
        left[i] === right[j]
          ? table[(i + 1) * width + j + 1]! + 1
          : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);

  const differences: RecoveryDifference[] = [];
  let open: { line: number; current: string[]; recovered: string[] } | null = null;
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) {
      if (open) differences.push(open);
      open = null;
      i++;
      j++;
      continue;
    }
    open ??= { line: start + i + 1, current: [], recovered: [] };
    if (
      j >= right.length ||
      (i < left.length && table[(i + 1) * width + j]! >= table[i * width + j + 1]!)
    )
      open.current.push(left[i++]!);
    else open.recovered.push(right[j++]!);
  }
  if (open) differences.push(open);
  return differences;
}

export function heldIdentity(key: string, offer: LatexVisualRecovery): HeldKey | undefined {
  if (offer.source !== null) return;
  try {
    const entry = JSON.parse(
      offer.identity.startsWith(UNSTORED) ? offer.identity.slice(UNSTORED.length) : offer.identity,
    );
    if (!isParkedEntry(entry) || !entry.snapshot || entry.text !== offer.text) return;
    const { kind, interactionId, sequence } = JSON.parse(entry.snapshot);
    if (kind === "raw-input" && typeof interactionId === "string" && Number.isSafeInteger(sequence))
      return { key, id: interactionId, sequence, text: entry.text };
  } catch {
    /* Legacy offers have no durable gesture identity. */
  }
}

// A disk choice or rename separates the gesture from the working text.
// Keep it available to copy even if the original editor has closed.
export function offerDetachedInput(row: HeldKey) {
  const held = parkUnappliedInput(row.key, row.text, row.id, null, row.sequence);
  window.dispatchEvent(
    new CustomEvent("scient-latex-held-input", { detail: { key: row.key, held } }),
  );
}

export async function restoreHeldKeys(key: string, leases?: readonly MarkdownPersistenceLease[]) {
  if (typeof indexedDB === "undefined") return;
  for (const row of await heldKeys(key)) {
    const { accepted } = row;
    const prior = readParked(key).find(
      ({ entry, identity }) => heldIdentity(key, offered(entry, identity, true))?.id === row.id,
    );
    const previous = prior && offered(prior.entry, prior.identity, true);
    const old = previous && heldIdentity(key, previous);
    // A different window can park a newer version while the database read is pending.
    if (
      old &&
      (old.sequence > row.sequence || (old.sequence === row.sequence && old.text !== row.text))
    )
      continue;
    const owner = accepted && leases?.find((lease) => lease.target.relativePath === accepted.path);
    const state = owner?.getSnapshot();
    if (
      accepted &&
      state &&
      !state.conflict &&
      !state.currentMissing &&
      state.baselineSource === accepted.source
    ) {
      if (previous && !removeRecovery(key, previous)) throw new Error("Held input changed");
      if (!(await retireHeldKey(row))) throw new Error("Equation checkpoint changed");
      continue;
    }
    // A restored working copy can contain the edit before it reaches disk.
    // Resume its existing sequence, never offer a second copy or retire early.
    if (accepted && owner && state && state.draftSource === accepted.source) {
      if (previous && !removeRecovery(key, previous)) throw new Error("Held input changed");
      const writer = recordGesture(
        key,
        row,
        (failed) => {
          if (failed)
            window.dispatchEvent(new CustomEvent("scient-latex-recovery-error", { detail: key }));
        },
        offerDetachedInput,
      );
      void writer.accepted(owner, accepted.source);
      continue;
    }
    if (old?.sequence === row.sequence) continue;
    const held = parkUnappliedInput(key, row.text, row.id, previous ?? null, row.sequence);
    if (!held.parked) throw new Error("Equation checkpoint could not be shown");
  }
}

// A stale bar must not dismiss newer committed text for the same gesture.
export async function discardHeldKey(key: string, shown: LatexVisualRecovery) {
  const row = heldIdentity(key, shown);
  if (!row) return false;
  const stored = (await heldKeys(key)).find((item) => item.id === row.id);
  if (stored && (stored.sequence !== row.sequence || stored.text !== row.text)) return false;
  if (!removeRecovery(key, shown)) return false;
  if (!stored || (await retireHeldKey(row))) return true;
  await restoreHeldKeys(key);
  return false;
}
