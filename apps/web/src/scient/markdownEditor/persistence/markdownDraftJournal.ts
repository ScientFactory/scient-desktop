/**
 * Recovery checkpoint storage: each source text is a twin, or a hash-verified
 * base snapshot plus a delta, plus (draft only) a bounded, chained edit journal.
 * Pure; markdownDraftCheckpoint.ts commits one plan per IndexedDB transaction.
 */
import { detachedSourceText, diffSourceStrings } from "@scientfactory/scient-document";
import * as Schema from "effect/Schema";

export const JOURNAL_SOURCES = [
  "draft",
  "baseline",
  "publication",
  "intent",
  "renameBaseline",
  "renameSource",
  "renameDraft",
] as const;
export type JournalSourceName = (typeof JOURNAL_SOURCES)[number];
export type JournalSources = Partial<Record<JournalSourceName, string>>;

/** Replace `from..to` of the earlier text with `text`. Offsets are UTF-16 code units. */
export type Hunk = readonly [from: number, to: number, text: string];

export interface JournalBlobRef {
  readonly id: number;
  readonly parts: readonly number[];
  readonly length: number;
  readonly hash: string;
}
export interface JournalDeltaRef {
  readonly id: number;
  /** Hash of the text the delta produces; pins the record to this head. */
  readonly hash: string;
}
export type JournalSourceRef =
  | { readonly same: JournalSourceName }
  | {
      readonly blob: JournalBlobRef;
      readonly delta: JournalDeltaRef | null;
      readonly edits: readonly number[];
      /** Hash chain over the base, the delta and every edit in order (see `chainStep`). */
      readonly chain: string;
      readonly length: number;
    };

export type JournalRecord =
  | {
      readonly kind: "part";
      readonly id: number;
      readonly text: string;
      readonly hash: string;
    }
  | {
      readonly kind: "delta";
      readonly id: number;
      readonly blob: number;
      readonly hunks: readonly Hunk[];
      readonly length: number;
      readonly hash: string;
    }
  | {
      readonly kind: "edit";
      readonly id: number;
      /** Length of the text the edit applies to. */
      readonly before: number;
      readonly from: number;
      readonly to: number;
      readonly text: string;
      /** Hash of `text`. */
      readonly inserted: string;
      /** Hash of the replaced text; with `lead` and `trail`, the edit's context. */
      readonly removed: string;
      readonly lead: string;
      readonly trail: string;
      /** The chain after this edit: its place in the journal and the head it belongs to. */
      readonly chain: string;
    };

export interface JournalHead {
  readonly recoveryJournal: 1;
  readonly token: string;
  /** Changes with every committed write, so a cached layout is never mistaken for another. */
  readonly layout: string;
  /** Checkpoint fields with every source text removed. */
  readonly fields: Readonly<Record<string, unknown>>;
  readonly sources: Readonly<Partial<Record<JournalSourceName, JournalSourceRef>>>;
  /** Every live record of this head and its stored size estimate in bytes. */
  readonly records: readonly (readonly [id: number, bytes: number])[];
  readonly bytes: number;
  /**
   * This copy's share of the database-wide total, at least `bytes`. The total
   * is checked only when a write outgrows it: typing never scans every copy,
   * and gradual growth is still counted.
   */
  readonly reserved: number;
  readonly next: number;
}

interface Form {
  readonly blob: JournalBlobRef;
  readonly hunks: readonly Hunk[];
}

/** What one committed head holds, kept in memory to plan the next write as deltas. */
export interface JournalState {
  readonly head: JournalHead;
  readonly values: ReadonlyMap<JournalSourceName, string>;
  readonly forms: ReadonlyMap<JournalSourceName, Form>;
  readonly blobs: ReadonlyMap<number, string>;
}

export interface JournalPlan {
  readonly head: JournalHead;
  readonly puts: readonly JournalRecord[];
  readonly deletes: readonly number[];
  /** Remove every record of the key before writing: a new layout. */
  readonly replaceAll: boolean;
  readonly state: JournalState;
}

export interface JournalLimits {
  /** Largest blob part, in UTF-16 code units. */
  readonly partChars: number;
  /** Edits kept in the draft journal before it is compacted. */
  readonly maxEdits: number;
  readonly maxEditBytes: number;
  /** Hunks a delta may hold before the text gets its own blob. */
  readonly maxHunks: number;
  /** A delta may carry at least this much text, or half the text it describes. */
  readonly minDeltaChars: number;
  readonly contextChars: number;
}

export const DEFAULT_JOURNAL_LIMITS: JournalLimits = {
  partChars: 1 << 20,
  maxEdits: 32,
  maxEditBytes: 512 * 1024,
  maxHunks: 2048,
  minDeltaChars: 16 * 1024,
  contextChars: 24,
};

/** Internal: a stored journal that does not reproduce its texts. Callers report their own copy. */
export class JournalCorruption extends Schema.TaggedError<JournalCorruption>()(
  "JournalCorruption",
  { reason: Schema.String },
) {}
export const isJournalCorruption = Schema.is(JournalCorruption);

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** 64-bit non-cryptographic hash; detects lost, stale or misordered records. */
export function hashSource(text: string): string {
  let h1 = 0xdeadbeef ^ text.length;
  let h2 = 0x41c6ce57 ^ text.length;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

/**
 * One exact hunk turning `before` into `after`, or null when they are equal.
 * The history's diff keeps surrogate pairs and CRLF whole.
 */
export function diffSources(before: string, after: string): Hunk | null {
  const [patch] = diffSourceStrings(before, after);
  return patch === undefined ? null : [patch.start, patch.end, patch.replacement];
}

/** Applies sorted, nonoverlapping hunks; refuses any that do not fit. */
export function applyHunks(base: string, hunks: readonly Hunk[]): string {
  if (hunks.length === 0) return base;
  const parts: string[] = [];
  let cursor = 0;
  for (const hunk of hunks) {
    if (!Array.isArray(hunk) || hunk.length !== 3)
      throw new JournalCorruption({ reason: "Malformed hunk." });
    const [from, to, text] = hunk;
    if (
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(to) ||
      typeof text !== "string" ||
      from < cursor ||
      to < from ||
      to > base.length
    )
      throw new JournalCorruption({ reason: "A recovery delta does not fit its base." });
    parts.push(base.slice(cursor, from), text);
    cursor = to;
  }
  parts.push(base.slice(cursor));
  return parts.join("");
}

/**
 * `hunks` turn a base into X; `edit` changes X into Y. Returns hunks turning the
 * base into Y. Touching hunks merge, so the result stays sorted and minimal in
 * count. Needs no text from the base.
 */
export function composeHunks(hunks: readonly Hunk[], edit: Hunk): Hunk[] {
  const [a, b, inserted] = edit;
  const out: Hunk[] = [];
  let shift = 0;
  let index = 0;
  for (; index < hunks.length; index++) {
    const hunk = hunks[index]!;
    const [from, to, text] = hunk;
    if (from + shift + text.length >= a) break;
    out.push(hunk);
    shift += text.length - (to - from);
  }
  let start = a - shift;
  let prefix = "";
  let endShift = shift;
  let last: { readonly to: number; readonly xFrom: number; readonly text: string } | undefined;
  for (; index < hunks.length; index++) {
    const [from, to, text] = hunks[index]!;
    const xFrom = from + endShift;
    if (xFrom > b) break;
    if (last === undefined && xFrom < a) {
      start = from;
      prefix = text.slice(0, a - xFrom);
    }
    last = { to, xFrom, text };
    endShift += text.length - (to - from);
  }
  let end = b - endShift;
  let suffix = "";
  if (last !== undefined && last.xFrom + last.text.length > b) {
    end = last.to;
    suffix = last.text.slice(b - last.xFrom);
  }
  // Kept in the cached layout state: never let it pin a whole draft it was sliced from.
  const text = detachedSourceText(prefix + inserted + suffix);
  if (start !== end || text.length > 0) out.push([start, end, text]);
  for (; index < hunks.length; index++) out.push(hunks[index]!);
  return out;
}

/** `applyHunks(base, hunks).slice(from, to)` without building the whole text. */
export function sliceThrough(
  base: string,
  hunks: readonly Hunk[],
  from: number,
  to: number,
): string {
  let out = "";
  let shift = 0;
  let position = from;
  for (const [hunkFrom, hunkTo, text] of hunks) {
    if (position >= to) break;
    const xFrom = hunkFrom + shift;
    const xTo = xFrom + text.length;
    if (xFrom > position) {
      const end = Math.min(to, xFrom);
      out += base.slice(position - shift, end - shift);
      position = end;
    }
    if (position < to && position < xTo) {
      const end = Math.min(to, xTo);
      out += text.slice(position - xFrom, end - xFrom);
      position = end;
    }
    shift += text.length - (hunkTo - hunkFrom);
  }
  if (position < to) out += base.slice(position - shift, to - shift);
  return out;
}

const chainStart = (blob: JournalBlobRef, delta: JournalDeltaRef | null) =>
  hashSource(`${blob.id}:${blob.hash}:${delta?.id ?? ""}:${delta?.hash ?? ""}`);
const chainStep = (
  chain: string,
  edit: Pick<
    Extract<JournalRecord, { kind: "edit" }>,
    "id" | "before" | "from" | "to" | "inserted" | "removed"
  >,
) =>
  hashSource(
    `${chain}:${edit.id}:${edit.before}:${edit.from}:${edit.to}:${edit.inserted}:${edit.removed}`,
  );

const hunkChars = (hunks: readonly Hunk[]) => hunks.reduce((sum, hunk) => sum + hunk[2].length, 0);

function recordBytes(record: JournalRecord): number {
  switch (record.kind) {
    case "part":
      return 2 * record.text.length + 64;
    case "delta":
      return 2 * hunkChars(record.hunks) + 24 * record.hunks.length + 96;
    case "edit":
      return 2 * (record.text.length + record.lead.length + record.trail.length) + 128;
  }
}

/** Every checkpoint of the recovery database together. */
export const JOURNAL_TOTAL_BYTES = 1024 * 1024 * 1024;

/**
 * Stored bytes one checkpoint may use: three UTF-16 copies of its largest
 * text, never below the former 4 MiB. The largest editable Markdown file
 * (64 MiB) fits; all checkpoints together stay within JOURNAL_TOTAL_BYTES.
 */
export function journalBudget(sources: JournalSources): number {
  let largest = 0;
  for (const name of JOURNAL_SOURCES) largest = Math.max(largest, sources[name]?.length ?? 0);
  return Math.min(400 * 1024 * 1024, Math.max(4 * 1024 * 1024, 6 * largest + 1024 * 1024));
}

/**
 * Plans the records for one checkpoint write. With `previous` (the state of the
 * stored head), unchanged texts write nothing and the draft appends one edit;
 * without it, every text is laid out anew.
 */
export function planJournalWrite(input: {
  readonly token: string;
  readonly layout: string;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly sources: JournalSources;
  readonly previous: JournalState | undefined;
  readonly nextId: number;
  readonly limits?: JournalLimits;
}): JournalPlan {
  const limits = input.limits ?? DEFAULT_JOURNAL_LIMITS;
  const { previous } = input;
  let nextId = input.nextId;
  const puts: JournalRecord[] = [];
  const sizes = new Map<number, number>(previous?.head.records);
  const blobs = new Map<number, string>();
  const refs: Partial<Record<JournalSourceName, JournalSourceRef>> = {};
  const values = new Map<JournalSourceName, string>();
  const forms = new Map<JournalSourceName, Form>();

  const put = (record: JournalRecord) => {
    puts.push(record);
    sizes.set(record.id, recordBytes(record));
  };
  const writeBlob = (text: string): Form => {
    const id = nextId++;
    const parts: number[] = [];
    for (let start = 0; start < text.length;) {
      let end = Math.min(text.length, start + limits.partChars);
      if (end < text.length && end - start > 1 && isHigh(text.charCodeAt(end - 1))) end--;
      const part = text.slice(start, end);
      const partId = nextId++;
      put({ kind: "part", id: partId, text: part, hash: hashSource(part) });
      parts.push(partId);
      start = end;
    }
    blobs.set(id, text);
    return { blob: { id, parts, length: text.length, hash: hashSource(text) }, hunks: [] };
  };
  const fits = (form: Form, value: string) =>
    form.hunks.length <= limits.maxHunks &&
    hunkChars(form.hunks) <= Math.max(limits.minDeltaChars, value.length >> 1);
  /** A reference without edits: the blob itself, the blob plus a new delta, or a new blob. */
  const plain = (form: Form, delta: JournalDeltaRef | null, length: number): JournalSourceRef => ({
    blob: form.blob,
    delta,
    edits: [],
    chain: chainStart(form.blob, delta),
    length,
  });
  const standalone = (value: string, form: Form): [JournalSourceRef, Form] => {
    if (form.hunks.length === 0) return [plain(form, null, value.length), form];
    if (!fits(form, value)) {
      const own = writeBlob(value);
      return [plain(own, null, value.length), own];
    }
    const delta = { id: nextId++, hash: hashSource(value) };
    put({
      kind: "delta",
      id: delta.id,
      blob: form.blob.id,
      hunks: form.hunks,
      length: value.length,
      hash: delta.hash,
    });
    return [plain(form, delta, value.length), form];
  };
  const resolvePrevious = (name: JournalSourceName) => {
    let ref = previous?.head.sources[name];
    for (let hops = 0; ref !== undefined && "same" in ref && hops < JOURNAL_SOURCES.length; hops++)
      ref = previous?.head.sources[ref.same];
    return ref === undefined || "same" in ref ? undefined : ref;
  };
  /** A text the stored head already holds, preferring the same name. */
  const previousMatch = (name: JournalSourceName, value: string) => {
    if (previous === undefined) return undefined;
    for (const candidate of [name, ...JOURNAL_SOURCES.filter((other) => other !== name)]) {
      if (previous.values.get(candidate) !== value) continue;
      const ref = resolvePrevious(candidate);
      const form = previous.forms.get(candidate);
      if (ref !== undefined && form !== undefined) return { candidate, ref, form };
    }
    return undefined;
  };
  const assign = (name: JournalSourceName, [ref, form]: readonly [JournalSourceRef, Form]) => {
    refs[name] = ref;
    forms.set(name, form);
  };
  const ownBlob = (value: string): [JournalSourceRef, Form] => {
    const own = writeBlob(value);
    return [plain(own, null, value.length), own];
  };

  for (const name of JOURNAL_SOURCES) {
    const value = input.sources[name];
    if (value === undefined) continue;
    const twin = JOURNAL_SOURCES.find((other) => values.has(other) && values.get(other) === value);
    values.set(name, value);
    if (twin !== undefined) {
      refs[name] = { same: twin };
      forms.set(name, forms.get(twin)!);
      continue;
    }
    const match = previousMatch(name, value);
    if (match !== undefined) {
      // Only the draft carries edits; another text equal to an edited draft gets its own delta.
      if (match.ref.edits.length === 0 || (name === "draft" && match.candidate === "draft"))
        assign(name, [match.ref, match.form]);
      else assign(name, standalone(value, match.form));
      continue;
    }
    if (name === "draft") {
      const before = previous?.values.get("draft");
      const ref = resolvePrevious("draft");
      const form = previous?.forms.get("draft");
      const edit = before === undefined ? null : diffSources(before, value);
      if (before === undefined || ref === undefined || form === undefined || edit === null) {
        assign("draft", ownBlob(value));
        continue;
      }
      const hunks = composeHunks(form.hunks, edit);
      const journalBytes = ref.edits.reduce((sum, id) => sum + (sizes.get(id) ?? 0), 0);
      if (
        ref.edits.length < limits.maxEdits &&
        journalBytes + 2 * edit[2].length <= limits.maxEditBytes
      ) {
        const [from, to, text] = edit;
        let leadStart = Math.max(0, from - limits.contextChars);
        if (leadStart < from && isLow(before.charCodeAt(leadStart))) leadStart++;
        let trailEnd = Math.min(before.length, to + limits.contextChars);
        if (trailEnd > to && isHigh(before.charCodeAt(trailEnd - 1))) trailEnd--;
        const facts = {
          id: nextId++,
          before: before.length,
          from,
          to,
          inserted: hashSource(text),
          removed: hashSource(before.slice(from, to)),
        };
        const chain = chainStep(ref.chain, facts);
        put({
          kind: "edit",
          ...facts,
          text,
          lead: before.slice(leadStart, from),
          trail: before.slice(to, trailEnd),
          chain,
        });
        assign("draft", [
          { ...ref, edits: [...ref.edits, facts.id], chain, length: value.length },
          { blob: form.blob, hunks },
        ]);
        continue;
      }
      // Compact the journal into one delta, or rebase onto a new blob.
      assign("draft", standalone(value, { blob: form.blob, hunks }));
      continue;
    }
    // Any other new text is expressed against the draft (always present, laid out first).
    const draft = values.get("draft");
    const draftForm = forms.get("draft");
    if (draft === undefined || draftForm === undefined) {
      assign(name, ownBlob(value));
      continue;
    }
    const edit = diffSources(draft, value)!;
    assign(
      name,
      standalone(value, { blob: draftForm.blob, hunks: composeHunks(draftForm.hunks, edit) }),
    );
  }

  const live = new Set<number>();
  for (const name of JOURNAL_SOURCES) {
    const ref = refs[name];
    if (ref === undefined || "same" in ref) continue;
    for (const id of ref.blob.parts) live.add(id);
    if (ref.delta !== null) live.add(ref.delta.id);
    for (const id of ref.edits) live.add(id);
    if (!blobs.has(ref.blob.id)) {
      const text = previous?.blobs.get(ref.blob.id);
      if (text === undefined) throw new Error("A recovery blob is missing from the journal state.");
      blobs.set(ref.blob.id, text);
    }
  }
  const records = [...live]
    .toSorted((left, right) => left - right)
    .map((id) => [id, sizes.get(id) ?? 0] as const);
  const deletes = (previous?.head.records ?? []).map(([id]) => id).filter((id) => !live.has(id));
  const fieldsBytes = 2 * JSON.stringify(input.fields).length + 512;
  const bytes = records.reduce((sum, [, size]) => sum + size, fieldsBytes);
  const head: JournalHead = {
    recoveryJournal: 1,
    token: input.token,
    layout: input.layout,
    fields: input.fields,
    sources: refs,
    records,
    bytes,
    reserved: bytes,
    next: nextId,
  };
  return {
    head,
    puts: puts.filter((record) => live.has(record.id)),
    deletes,
    replaceAll: previous === undefined,
    state: { head, values, forms, blobs },
  };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const isId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** Cheap structural check, enough for an ownership compare-and-replace. */
export function isJournalHead(value: unknown): value is JournalHead {
  return (
    isObject(value) &&
    value.recoveryJournal === 1 &&
    typeof value.token === "string" &&
    typeof value.layout === "string" &&
    isObject(value.fields) &&
    isObject(value.sources) &&
    Array.isArray(value.records) &&
    value.records.every(
      (entry) => Array.isArray(entry) && entry.length === 2 && isId(entry[0]) && isId(entry[1]),
    ) &&
    isId(value.next) &&
    isId(value.bytes) &&
    (value.reserved === undefined || isId(value.reserved))
  );
}

function isBlobRef(value: unknown): value is JournalBlobRef {
  return (
    isObject(value) &&
    isId(value.id) &&
    Array.isArray(value.parts) &&
    value.parts.every(isId) &&
    isId(value.length) &&
    typeof value.hash === "string"
  );
}

const isDeltaRef = (value: unknown): value is JournalDeltaRef =>
  isObject(value) && isId(value.id) && typeof value.hash === "string";

/**
 * Rebuilds and verifies every text of a head from its records. Base snapshots
 * and deltas are checked by hash, each edit by its context, its inserted and
 * removed text and the chain that ties it to its place and to the head. Edits
 * are checked through the hunks they compose, so the text is built once.
 */
export function readJournal(
  head: JournalHead,
  records: ReadonlyMap<number, unknown>,
): { readonly sources: JournalSources; readonly state: JournalState } {
  const liveIds = new Set(head.records.map(([id]) => id));
  const record = (id: number): Record<string, unknown> => {
    const value = records.get(id);
    if (!liveIds.has(id) || !isObject(value) || value.id !== id)
      throw new JournalCorruption({ reason: "A recovery record is missing." });
    return value;
  };
  const blobs = new Map<number, string>();
  const blobText = (ref: JournalBlobRef): string => {
    const cached = blobs.get(ref.id);
    if (cached !== undefined) {
      // Verified when first read; another reference must name the same snapshot.
      if (cached.length !== ref.length || verified.get(ref.id) !== ref.hash)
        throw new JournalCorruption({
          reason: "Two recovery texts disagree on one base snapshot.",
        });
      return cached;
    }
    const parts = ref.parts.map((id) => {
      const part = record(id);
      if (
        part.kind !== "part" ||
        typeof part.text !== "string" ||
        hashSource(part.text) !== part.hash
      )
        throw new JournalCorruption({ reason: "A recovery base snapshot is damaged." });
      return part.text;
    });
    const text = parts.join("");
    if (text.length !== ref.length || hashSource(text) !== ref.hash)
      throw new JournalCorruption({
        reason: "A recovery base snapshot does not match its record.",
      });
    blobs.set(ref.id, text);
    verified.set(ref.id, ref.hash);
    return text;
  };
  const verified = new Map<number, string>();
  const sources: JournalSources = {};
  const values = new Map<JournalSourceName, string>();
  const forms = new Map<JournalSourceName, Form>();
  for (const name of JOURNAL_SOURCES) {
    const ref: unknown = head.sources[name];
    if (ref === undefined) continue;
    if (!isObject(ref))
      throw new JournalCorruption({ reason: "A recovery source reference is malformed." });
    if ("same" in ref) {
      const twin = ref.same as JournalSourceName;
      const value = values.get(twin);
      if (value === undefined || JOURNAL_SOURCES.indexOf(twin) >= JOURNAL_SOURCES.indexOf(name))
        throw new JournalCorruption({ reason: "A recovery source refers to a missing twin." });
      sources[name] = value;
      values.set(name, value);
      forms.set(name, forms.get(twin)!);
      continue;
    }
    if (
      !isBlobRef(ref.blob) ||
      !(ref.delta === null || isDeltaRef(ref.delta)) ||
      !Array.isArray(ref.edits) ||
      !ref.edits.every(isId) ||
      typeof ref.chain !== "string" ||
      !isId(ref.length) ||
      (ref.edits.length > 0 && name !== "draft")
    )
      throw new JournalCorruption({ reason: "A recovery source reference is malformed." });
    const blob = ref.blob;
    const deltaRef = ref.delta as JournalDeltaRef | null;
    let base = blobText(blob);
    let hunks: readonly Hunk[] = [];
    if (deltaRef !== null) {
      const delta = record(deltaRef.id);
      if (
        delta.kind !== "delta" ||
        delta.blob !== blob.id ||
        delta.hash !== deltaRef.hash ||
        !Array.isArray(delta.hunks)
      )
        throw new JournalCorruption({ reason: "A recovery delta does not belong to its base." });
      hunks = delta.hunks as Hunk[];
      base = applyHunks(base, hunks);
      if (base.length !== delta.length || hashSource(base) !== delta.hash)
        throw new JournalCorruption({ reason: "A recovery delta does not reproduce its text." });
    }
    let chain = chainStart(blob, deltaRef);
    let edited: readonly Hunk[] = [];
    let length = base.length;
    for (const id of ref.edits as number[]) {
      const edit = record(id);
      const { before, from, to, text, lead, trail } = edit;
      if (
        edit.kind !== "edit" ||
        before !== length ||
        !isId(from) ||
        !isId(to) ||
        from > to ||
        to > length ||
        typeof text !== "string" ||
        typeof lead !== "string" ||
        typeof trail !== "string" ||
        from < lead.length ||
        typeof edit.inserted !== "string" ||
        typeof edit.removed !== "string" ||
        hashSource(text) !== edit.inserted ||
        sliceThrough(base, edited, from - lead.length, from) !== lead ||
        sliceThrough(base, edited, to, Math.min(length, to + trail.length)) !== trail ||
        hashSource(sliceThrough(base, edited, from, to)) !== edit.removed
      )
        throw new JournalCorruption({
          reason: "A recovery edit does not apply to the text before it.",
        });
      chain = chainStep(chain, {
        id,
        before,
        from,
        to,
        inserted: edit.inserted,
        removed: edit.removed,
      });
      if (edit.chain !== chain)
        throw new JournalCorruption({ reason: "A recovery edit is out of its journal's order." });
      edited = composeHunks(edited, [from, to, text]);
      hunks = composeHunks(hunks, [from, to, text]);
      length += text.length - (to - from);
    }
    if (chain !== ref.chain)
      throw new JournalCorruption({
        reason: "A recovery journal does not end where its head does.",
      });
    const text = applyHunks(base, edited);
    if (text.length !== ref.length)
      throw new JournalCorruption({
        reason: "A recovered text does not have its recorded length.",
      });
    sources[name] = text;
    values.set(name, text);
    forms.set(name, { blob, hunks });
  }
  if (sources.draft === undefined)
    throw new JournalCorruption({ reason: "A recovery copy has no draft." });
  return { sources, state: { head, values, forms, blobs } };
}
