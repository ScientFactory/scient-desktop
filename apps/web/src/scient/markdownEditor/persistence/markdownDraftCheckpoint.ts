import { msg } from "gt-react";

import { createIndexedDbConnection } from "~/scient/storage/indexedDbConnection";
import { randomUUID } from "~/lib/utils";
import type {
  DocumentAuthorizedCurrentReview,
  DocumentFilePublicationAttention,
  DocumentPersistenceAttention,
  DocumentPublicationOutcome,
  DocumentSaveIntent,
} from "@scientfactory/scient-document";
import type { MarkdownPersistenceSnapshot } from "@scientfactory/scient-markdown";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProjectFilePublicationAttention } from "@t3tools/contracts/project";
import * as Schema from "effect/Schema";

import {
  isJournalHead,
  JOURNAL_TOTAL_BYTES,
  isJournalCorruption,
  journalBudget,
  planJournalWrite,
  readJournal,
  type JournalHead,
  type JournalPlan,
  type JournalSources,
  type JournalState,
} from "./markdownDraftJournal";

const RenameTarget = Schema.Struct({
  environmentId: EnvironmentId,
  cwd: Schema.String,
  relativePath: Schema.String,
});
const renameFields = {
  mutationId: Schema.String,
  from: RenameTarget,
  destination: RenameTarget,
  removeEmptyFolders: Schema.optionalKey(Schema.Literal(true)),
  acknowledgement: Schema.optionalKey(
    Schema.Struct({
      destinationRelativePath: Schema.String,
      revision: Schema.String,
    }),
  ),
};
const RenameIntent = Schema.Struct({
  ...renameFields,
  expectedRevision: Schema.String,
  baselineSource: Schema.String,
  source: Schema.String,
  draftSource: Schema.String,
});
export type DocumentRenameIntent = typeof RenameIntent.Type;

const MetadataRenameCheckpoint = Schema.Struct({
  kind: Schema.Literal("file-rename"),
  token: Schema.String,
  /** Binary/oversized files can rename without inventing a textual baseline. */
  intent: Schema.Struct({
    ...renameFields,
    expectedRevision: Schema.optionalKey(Schema.String),
  }),
});
export type MetadataFileRenameCheckpoint = typeof MetadataRenameCheckpoint.Type;
export type MetadataFileRenameIntent = MetadataFileRenameCheckpoint["intent"];

const isMetadataRenameCheckpoint = Schema.is(MetadataRenameCheckpoint);
function decodeMetadataRename(value: unknown): MetadataFileRenameCheckpoint | undefined {
  if (value === undefined) return undefined;
  if (!isMetadataRenameCheckpoint(value))
    throw new Error(
      "The file rename checkpoint could not be read; its owner and copy are preserved.",
    );
  return value;
}
const GenericSaveState = Schema.Struct({
  editRevision: Schema.Number,
  confirmedEditRevision: Schema.Number,
  failureKind: Schema.NullOr(
    Schema.Literals([
      "conflict",
      "rolled_back",
      "transient",
      "operation",
      "disconnected",
      "terminal",
      "recovery_required",
      "target_changed",
      "mutation_unavailable",
      "mutation_intent_conflict",
      "outcome_unknown",
    ]),
  ),
  acceptedMissingHold: Schema.Boolean,
  unchangedRefusal: Schema.Boolean,
  recoveryReceiptPending: Schema.Boolean,
  resolvedRecoveryId: Schema.NullOr(Schema.String),
  authorizedRecovery: Schema.NullOr(
    Schema.Struct({
      recoveryId: Schema.String,
      currentRevision: Schema.NullOr(Schema.String),
    }),
  ),
  pendingReview: Schema.NullOr(
    Schema.Struct({
      recoveryId: Schema.NullOr(Schema.String),
      currentRevision: Schema.NullOr(Schema.String),
    }),
  ),
});
export type GenericFileSaveCheckpointState = typeof GenericSaveState.Type;

const isProjectFilePublicationAttention = Schema.is(ProjectFilePublicationAttention);
const isAuthorizedCurrentReview = Schema.is(
  Schema.Struct({
    recoveryId: Schema.String,
    currentRevision: Schema.NullOr(Schema.String),
  }),
);
const isRenameIntent = Schema.is(RenameIntent);
const isGenericSaveState = Schema.is(GenericSaveState);

/**
 * Why a file's recovery copy is not kept. Each leaves the stored bytes as they
 * are; the text stays open and can be saved as a copy.
 */
export const RECOVERY_COPY_FAILURES = [
  "unavailable", // storage could not be reached
  "damaged", // the copy or its journal records are corrupt or missing
  "unknown-format", // not a form this version can read
  "owned", // another editor or file operation owns the copy
  "unreviewed", // unreadable at open, now readable and holding text: reopen to review
  "too-large", // over this copy's own budget; a smaller text may fit
  "full", // no room left in recovery storage as a whole
] as const;
export type RecoveryCopyFailureKind = (typeof RECOVERY_COPY_FAILURES)[number];

const RECOVERY_COPY_MESSAGES: Record<RecoveryCopyFailureKind, string> = {
  unavailable: "Recovery storage is unavailable; this file is not saved until it returns.",
  damaged: "This file's recovery data could not be read; it has been preserved.",
  "unknown-format":
    "This file's recovery copy is in a format this version cannot read; it has been preserved.",
  owned: "Another editor owns this file's recovery checkpoint; its draft has been preserved.",
  unreviewed: "This file's recovery copy holds unreviewed text; reopen the file to review it.",
  "too-large": "This file's recovery checkpoint exceeds its storage budget.",
  full: "Recovery storage is full.",
};

/** Carries only its kind and a fixed sentence; storage errors stay in `cause` for logs. */
export class RecoveryCopyFailure extends Schema.TaggedError<RecoveryCopyFailure>()(
  "RecoveryCopyFailure",
  {
    kind: Schema.Literals(RECOVERY_COPY_FAILURES),
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
export const isRecoveryCopyFailure = Schema.is(RecoveryCopyFailure);

const recoveryCopyFailure = (kind: RecoveryCopyFailureKind, cause?: unknown) =>
  new RecoveryCopyFailure({
    kind,
    message: RECOVERY_COPY_MESSAGES[kind],
    ...(cause === undefined ? {} : { cause }),
  });

/** A recovery storage error as a failure: a full quota is `full`, anything unrecognised `unavailable`. */
export const asRecoveryCopyFailure = (error: unknown): RecoveryCopyFailure =>
  isRecoveryCopyFailure(error)
    ? error
    : recoveryCopyFailure(
        error instanceof DOMException && error.name === "QuotaExceededError"
          ? "full"
          : "unavailable",
        error,
      );

/** The recovery-copy failure behind an error, through its causes. */
export function recoveryCopyFailureKind(error: unknown): RecoveryCopyFailureKind | null {
  for (let current = error, depth = 0; depth < 4; depth++) {
    if (isRecoveryCopyFailure(current)) return current.kind;
    if (typeof current !== "object" || current === null || !("cause" in current)) return null;
    current = current.cause;
  }
  return null;
}

/** Sorts a stored value no text read accepted, without reading it any further. */
function unreadableKind(value: unknown): RecoveryCopyFailureKind {
  if (isMetadataRenameCheckpoint(value)) return "owned";
  if (typeof value !== "object" || value === null) return "unknown-format";
  if ("recoveryJournal" in value) return value.recoveryJournal === 1 ? "damaged" : "unknown-format";
  return "token" in value || "baselineSource" in value || "draftSource" in value
    ? "damaged"
    : "unknown-format";
}

function genericStateHoldsRecovery(state: GenericFileSaveCheckpointState | undefined): boolean {
  return (
    state !== undefined &&
    (state.failureKind !== null ||
      state.acceptedMissingHold ||
      state.unchangedRefusal ||
      state.recoveryReceiptPending ||
      state.authorizedRecovery !== null ||
      state.pendingReview !== null)
  );
}

export interface MarkdownDraftCheckpoint {
  readonly token: string;
  readonly baselineSource: string;
  readonly baselineRevision: string;
  readonly draftSource: string;
  readonly publicationSource?: string | null;
  readonly attention?: DocumentPersistenceAttention | null;
  readonly publicationIntent?: DocumentSaveIntent | null;
  readonly renameIntent?: DocumentRenameIntent | null;
  readonly genericSaveState?: GenericFileSaveCheckpointState;
  readonly publicationAttention?: DocumentFilePublicationAttention | null;
  readonly publicationOutcome?: DocumentPublicationOutcome | null;
  readonly attentionMutationId?: string | null;
  readonly currentMissing?: boolean;
  readonly authorizedCurrentReview?: DocumentAuthorizedCurrentReview | null;
  /**
   * Whether a conflict was open when this copy was taken. Absent in copies
   * written before it was recorded; only an explicit `false` counts as evidence.
   */
  readonly conflict?: boolean;
}

/**
 * A copy that provably holds nothing to recover: taken with no conflict open,
 * no unsaved source and no publication other than its baseline. Copies that
 * predate the conflict field never qualify.
 */
export function checkpointHoldsNothing(checkpoint: MarkdownDraftCheckpoint): boolean {
  return (
    checkpoint.conflict === false &&
    checkpoint.attention == null &&
    checkpoint.publicationAttention == null &&
    checkpoint.publicationIntent == null &&
    checkpoint.renameIntent == null &&
    checkpoint.authorizedCurrentReview == null &&
    !genericStateHoldsRecovery(checkpoint.genericSaveState) &&
    checkpoint.currentMissing !== true &&
    checkpoint.draftSource === checkpoint.baselineSource &&
    (checkpoint.publicationSource == null ||
      checkpoint.publicationSource === checkpoint.baselineSource)
  );
}

export interface MarkdownDraftCheckpointStore {
  /** Rejects with a `RecoveryCopyFailure` when a copy exists but cannot be read. */
  read(key: string): Promise<MarkdownDraftCheckpoint | undefined>;
  /** Compare and replace in one storage transaction; never erase another owner's draft. */
  replace(
    key: string,
    expectedToken: string | undefined,
    next: MarkdownDraftCheckpoint | undefined,
  ): Promise<boolean>;
  /** Same physical journal; textual and metadata-only owners cannot overwrite one another. */
  readMetadataRename?(key: string): Promise<MetadataFileRenameCheckpoint | undefined>;
  replaceMetadataRename?(
    key: string,
    expectedToken: string | undefined,
    next: MetadataFileRenameCheckpoint | undefined,
  ): Promise<boolean>;
}

const MAX_CHECKPOINT_BYTES = 4 * 1024 * 1024;
const MAX_CHECKPOINTS = 32;
export const documentRecoveryDatabase = createIndexedDbConnection({
  name: "scient-markdown-drafts",
  version: 2,
  upgrade: (database) => {
    for (const name of ["drafts", "document-input-owners", "document-input-blocks"])
      if (!database.objectStoreNames.contains(name)) database.createObjectStore(name);
  },
  blockedMessage: msg("Markdown recovery storage is blocked."),
});

function decode(value: unknown): MarkdownDraftCheckpoint | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== "object" ||
    value === null ||
    !("token" in value) ||
    typeof value.token !== "string" ||
    !("baselineSource" in value) ||
    typeof value.baselineSource !== "string" ||
    !("baselineRevision" in value) ||
    typeof value.baselineRevision !== "string" ||
    !("draftSource" in value) ||
    typeof value.draftSource !== "string"
  ) {
    throw new Error("This file's recovery data could not be read; it has been preserved.");
  }
  const intent = "publicationIntent" in value ? value.publicationIntent : null;
  if (
    intent != null &&
    (typeof intent !== "object" ||
      !("mutationId" in intent) ||
      typeof intent.mutationId !== "string" ||
      !("source" in intent) ||
      typeof intent.source !== "string" ||
      !("expectedRevision" in intent) ||
      typeof intent.expectedRevision !== "string" ||
      !("editVersion" in intent) ||
      typeof intent.editVersion !== "number" ||
      !Number.isSafeInteger(intent.editVersion) ||
      intent.editVersion < 0 ||
      ("createOnly" in intent && intent.createOnly !== undefined && intent.createOnly !== true))
  )
    throw new Error("The pending file mutation identity could not be read; its copy is preserved.");
  const publicationAttention =
    "publicationAttention" in value ? (value.publicationAttention ?? null) : null;
  if (publicationAttention != null && !isProjectFilePublicationAttention(publicationAttention))
    throw new Error(
      "The retained file recovery reference could not be read; its copy is preserved.",
    );
  if ("currentMissing" in value && typeof value.currentMissing !== "boolean")
    throw new Error("The missing-current recovery state could not be read; its copy is preserved.");
  const authorizedCurrentReview =
    "authorizedCurrentReview" in value ? (value.authorizedCurrentReview ?? null) : null;
  if (
    authorizedCurrentReview != null &&
    (!isAuthorizedCurrentReview(authorizedCurrentReview) ||
      publicationAttention == null ||
      authorizedCurrentReview.recoveryId !== publicationAttention.recoveryId)
  )
    throw new Error("The reviewed current authorization could not be read; its copy is preserved.");
  const renameIntent = "renameIntent" in value ? value.renameIntent : null;
  if (renameIntent != null && !isRenameIntent(renameIntent))
    throw new Error("The pending rename identity could not be read; its copy is preserved.");
  const genericSaveState = "genericSaveState" in value ? value.genericSaveState : undefined;
  if (
    genericSaveState !== undefined &&
    (!isGenericSaveState(genericSaveState) ||
      !Number.isSafeInteger(genericSaveState.editRevision) ||
      !Number.isSafeInteger(genericSaveState.confirmedEditRevision) ||
      genericSaveState.editRevision < 0 ||
      genericSaveState.confirmedEditRevision < 0 ||
      genericSaveState.confirmedEditRevision > genericSaveState.editRevision)
  )
    throw new Error("The file recovery authorization could not be read; its copy is preserved.");
  return {
    token: value.token,
    baselineSource: value.baselineSource,
    baselineRevision: value.baselineRevision,
    draftSource: value.draftSource,
    publicationSource:
      "publicationSource" in value && typeof value.publicationSource === "string"
        ? value.publicationSource
        : null,
    publicationIntent: intent as DocumentSaveIntent | null,
    renameIntent: renameIntent as DocumentRenameIntent | null,
    ...(genericSaveState === undefined
      ? {}
      : {
          genericSaveState: genericSaveState as GenericFileSaveCheckpointState,
        }),
    publicationAttention,
    authorizedCurrentReview,
    ...("currentMissing" in value ? { currentMissing: value.currentMissing as boolean } : {}),
    ...("publicationOutcome" in value &&
    (value.publicationOutcome === "unchanged" || value.publicationOutcome === "retained-attention")
      ? { publicationOutcome: value.publicationOutcome }
      : {}),
    ...("attentionMutationId" in value && typeof value.attentionMutationId === "string"
      ? { attentionMutationId: value.attentionMutationId }
      : {}),
    ...("attention" in value &&
    (value.attention === null ||
      value.attention === "recovery_required" ||
      value.attention === "target_changed" ||
      value.attention === "mutation_unavailable" ||
      value.attention === "mutation_intent_conflict" ||
      value.attention === "outcome_unknown")
      ? { attention: value.attention }
      : {}),
    // Absent or malformed is unknown, never evidence of a clean copy.
    ...("conflict" in value && typeof value.conflict === "boolean"
      ? { conflict: value.conflict }
      : {}),
  };
}

/**
 * Journal records live at `[key, numericId]` in the block store, whose other
 * owner (documentInputCheckpoint.ts) uses only `[key, stringId]`. Outside
 * `drafts` they never count against MAX_CHECKPOINTS, even in older builds.
 */
const RECORDS = "document-input-blocks";
const journalRecords = (key: string) => IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER]);
/** Every string key sorts before every array key: this range holds heads only. */
const heads = () => IDBKeyRange.upperBound([], true);
const unreadable = "This file's recovery data could not be read; it has been preserved.";

/** Splits a checkpoint into its source texts and the fields stored beside them. */
function checkpointSources(checkpoint: MarkdownDraftCheckpoint): {
  readonly sources: JournalSources;
  readonly fields: Record<string, unknown>;
} {
  const {
    token: _token,
    baselineSource,
    draftSource,
    publicationSource,
    publicationIntent,
    renameIntent,
    ...fields
  } = checkpoint;
  const sources: { -readonly [K in keyof JournalSources]: JournalSources[K] } = {
    draft: draftSource,
    baseline: baselineSource,
  };
  if (typeof publicationSource === "string") sources.publication = publicationSource;
  const stored: Record<string, unknown> = { ...fields };
  if (publicationIntent != null) {
    const { source, ...intent } = publicationIntent;
    sources.intent = source;
    stored.publicationIntent = intent;
  } else if (publicationIntent !== undefined) stored.publicationIntent = publicationIntent;
  if (renameIntent != null) {
    const {
      baselineSource: renameBaseline,
      source,
      draftSource: renameDraft,
      ...intent
    } = renameIntent;
    sources.renameBaseline = renameBaseline;
    sources.renameSource = source;
    sources.renameDraft = renameDraft;
    stored.renameIntent = intent;
  } else if (renameIntent !== undefined) stored.renameIntent = renameIntent;
  return { sources, fields: stored };
}

/** The inverse of `checkpointSources`, before the ordinary decode validates it. */
function journalCheckpoint(head: JournalHead, sources: JournalSources): unknown {
  const fields: Record<string, unknown> = { ...head.fields };
  const intent = fields.publicationIntent;
  if (intent != null) {
    if (typeof intent !== "object" || sources.intent === undefined) throw new Error(unreadable);
    fields.publicationIntent = { ...intent, source: sources.intent };
  }
  const rename = fields.renameIntent;
  if (rename != null) {
    if (
      typeof rename !== "object" ||
      sources.renameBaseline === undefined ||
      sources.renameSource === undefined ||
      sources.renameDraft === undefined
    )
      throw new Error(unreadable);
    fields.renameIntent = {
      ...rename,
      baselineSource: sources.renameBaseline,
      source: sources.renameSource,
      draftSource: sources.renameDraft,
    };
  }
  return {
    ...fields,
    token: head.token,
    baselineSource: sources.baseline,
    draftSource: sources.draft,
    ...(sources.publication === undefined ? {} : { publicationSource: sources.publication }),
  };
}

/** Recognises either stored form without rebuilding sources: enough for ownership. */
function decodeOwner(value: unknown): { readonly token: string } | undefined {
  if (isJournalHead(value)) return value;
  return decode(value);
}

/**
 * Pre-journal copies are read as stored and become journals on their owner's
 * next write. The state of heads read or written here plans the next write as
 * deltas, and only while the stored head still carries the same layout id.
 */
export function createIndexedDbMarkdownDrafts(
  database: Pick<typeof documentRecoveryDatabase, "transaction"> = documentRecoveryDatabase,
  options: { readonly totalBytes?: number } = {},
): MarkdownDraftCheckpointStore {
  const totalBytes = options.totalBytes ?? JOURNAL_TOTAL_BYTES;
  const states = new Map<string, JournalState>();
  const remember = (key: string, state: JournalState | undefined) => {
    states.delete(key);
    if (state === undefined) return;
    states.set(key, state);
    // A forgotten state costs only one full write later.
    for (const stale of states.keys()) {
      if (states.size <= 16) break;
      states.delete(stale);
    }
  };

  const readStored = (key: string): Promise<unknown> =>
    database.transaction(
      "drafts",
      "readonly",
      (transaction) =>
        new Promise<unknown>((resolve, reject) => {
          const request = transaction.objectStore("drafts").get(key);
          request.addEventListener("success", () => resolve(request.result));
          request.addEventListener("error", () => reject(request.error));
        }),
    );

  const replaceOther = <T extends { readonly token: string }>(
    key: string,
    expectedToken: string | undefined,
    next: T | undefined,
    decodeBefore: (value: unknown) => T | undefined,
  ) =>
    database.transaction("drafts", "readwrite", (transaction) =>
      replaceDraft(transaction, key, expectedToken, next, decodeBefore),
    );

  return {
    async read(key) {
      let stored: { head: unknown; records: unknown[] };
      try {
        stored = await database.transaction(
          ["drafts", RECORDS],
          "readonly",
          (transaction) =>
            new Promise<{ head: unknown; records: unknown[] }>((resolve, reject) => {
              const head = transaction.objectStore("drafts").get(key);
              const records = transaction.objectStore(RECORDS).getAll(journalRecords(key));
              transaction.addEventListener("complete", () =>
                resolve({ head: head.result, records: records.result }),
              );
              transaction.addEventListener("abort", () =>
                reject(transaction.error ?? new Error("Recovery read was interrupted.")),
              );
            }),
        );
      } catch (error) {
        throw recoveryCopyFailure("unavailable", error);
      }
      try {
        if (!isJournalHead(stored.head)) {
          remember(key, undefined);
          return decode(stored.head);
        }
        const byId = new Map<number, unknown>();
        for (const record of stored.records)
          if (typeof record === "object" && record !== null && "id" in record)
            byId.set(record.id as number, record);
        const rebuilt = readJournal(stored.head, byId);
        const checkpoint = decode(journalCheckpoint(stored.head, rebuilt.sources));
        remember(key, rebuilt.state);
        return checkpoint;
      } catch (error) {
        remember(key, undefined);
        throw recoveryCopyFailure(
          isJournalCorruption(error) ? "damaged" : unreadableKind(stored.head),
          error,
        );
      }
    },
    replace(key, expectedToken, next) {
      if (next === undefined)
        return database.transaction(["drafts", RECORDS], "readwrite", (transaction) =>
          replaceJournal(transaction, key, expectedToken, undefined, () => {
            remember(key, undefined);
          }),
        );
      const { sources, fields } = checkpointSources(next);
      const budget = journalBudget(sources);
      return database.transaction(["drafts", RECORDS], "readwrite", (transaction) =>
        replaceJournal(
          transaction,
          key,
          expectedToken,
          (stored) => {
            const nextId = isJournalHead(stored) ? stored.next : 1;
            const state = states.get(key);
            const previous =
              isJournalHead(stored) && state?.head.layout === stored.layout ? state : undefined;
            const plan = (from: JournalState | undefined) =>
              planJournalWrite({
                token: next.token,
                layout: randomUUID(),
                fields,
                sources,
                previous: from,
                nextId,
              });
            let planned = plan(previous);
            // A layout grown past its budget is written anew before the copy is refused.
            if (planned.head.bytes > budget && previous !== undefined) planned = plan(undefined);
            if (planned.head.bytes > budget) throw recoveryCopyFailure("too-large");
            const reserved = reservation(planned.head.bytes, reservedBytes(stored), budget);
            const head = { ...planned.head, reserved };
            return { ...planned, head, state: { ...planned.state, head } };
          },
          (state) => remember(key, state),
          totalBytes,
        ),
      );
    },
    async readMetadataRename(key) {
      return decodeMetadataRename(await readStored(key));
    },
    async replaceMetadataRename(key, expectedToken, next) {
      if (next !== undefined && 2 * JSON.stringify(next).length > MAX_CHECKPOINT_BYTES)
        throw new Error("File rename checkpoint exceeds its storage budget.");
      return replaceOther(key, expectedToken, next, decodeMetadataRename);
    },
  };
}

export const indexedDbMarkdownDrafts: MarkdownDraftCheckpointStore =
  createIndexedDbMarkdownDrafts();

function replaceDraft<T extends { readonly token: string }>(
  transaction: IDBTransaction,
  key: string,
  expectedToken: string | undefined,
  next: T | undefined,
  decodeBefore: (value: unknown) => T | undefined,
) {
  return new Promise<boolean>((resolve, reject) => {
    const store = transaction.objectStore("drafts");
    let accepted = false;
    transaction.addEventListener("complete", () => resolve(accepted));
    transaction.addEventListener("abort", () =>
      reject(transaction.error ?? new Error("Recovery write was interrupted.")),
    );
    transaction.addEventListener("error", () => reject(transaction.error));
    const request = store.get(key);
    request.addEventListener("success", () => {
      let before: T | undefined;
      try {
        before = decodeBefore(request.result);
      } catch {
        transaction.abort();
        return;
      }
      if (before?.token !== expectedToken) return;
      const write = () => {
        if (next) store.put(next, key);
        else store.delete(key);
        accepted = true;
      };
      if (before || !next) {
        write();
        return;
      }
      const count = store.count(heads());
      count.addEventListener("success", () => {
        if (count.result >= MAX_CHECKPOINTS) transaction.abort();
        else write();
      });
    });
  });
}

/** Smallest step a reservation grows by, so typing outgrows it rarely. */
const RESERVATION_STEP = 1024 * 1024;

/**
 * A copy's share after a write of `bytes`: kept while it fits; grown by a step
 * (checked against the total) once outgrown; released to one step of headroom,
 * which needs no check, after the copy shrinks.
 */
function reservation(bytes: number, held: number, budget: number): number {
  const step = Math.max(RESERVATION_STEP, bytes >> 3);
  if (bytes > held) return Math.max(bytes, Math.min(budget, bytes + step));
  return bytes + 2 * step < held ? bytes + step : held;
}

/** A head-store record's share of the total: a journal's reservation, otherwise its size. */
function reservedBytes(value: unknown): number {
  if (value === undefined) return 0;
  if (isJournalHead(value)) return value.reserved ?? value.bytes;
  let bytes = 512;
  const visit = (item: unknown, depth: number) => {
    if (typeof item === "string") bytes += 2 * item.length;
    else if (typeof item === "object" && item !== null && depth < 4)
      for (const child of Object.values(item)) visit(child, depth + 1);
  };
  visit(value, 0);
  return bytes;
}

/**
 * One compare-and-replace of a text checkpoint: ownership, journal records,
 * compaction and removal of records no longer referenced commit together or
 * not at all. `committed` runs only after the transaction completes.
 */
function replaceJournal(
  transaction: IDBTransaction,
  key: string,
  expectedToken: string | undefined,
  planFor: ((stored: unknown) => JournalPlan) | undefined,
  committed: (state: JournalState | undefined) => void,
  totalBytes = JOURNAL_TOTAL_BYTES,
): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    const store = transaction.objectStore("drafts");
    const records = transaction.objectStore(RECORDS);
    let accepted: JournalPlan | "removed" | undefined;
    let failure: unknown;
    transaction.addEventListener("complete", () => {
      if (accepted !== undefined) committed(accepted === "removed" ? undefined : accepted.state);
      resolve(accepted !== undefined);
    });
    transaction.addEventListener("abort", () =>
      reject(failure ?? transaction.error ?? new Error("Recovery write was interrupted.")),
    );
    transaction.addEventListener("error", () => reject(failure ?? transaction.error));
    const request = store.get(key);
    request.addEventListener("success", () => {
      let before: { readonly token: string } | undefined;
      try {
        before = decodeOwner(request.result);
      } catch {
        transaction.abort();
        return;
      }
      if (before?.token !== expectedToken) return;
      const commit = (plan: JournalPlan) => {
        if (plan.replaceAll) records.delete(journalRecords(key));
        for (const id of plan.deletes) records.delete([key, id]);
        for (const record of plan.puts) records.put(record, [key, record.id]);
        store.put(plan.head, key);
        accepted = plan;
      };
      const write = () => {
        if (planFor === undefined) {
          records.delete(journalRecords(key));
          store.delete(key);
          accepted = "removed";
          return;
        }
        let plan: JournalPlan;
        try {
          plan = planFor(request.result);
        } catch (error) {
          failure = error;
          transaction.abort();
          return;
        }
        const held = reservedBytes(request.result);
        if (plan.head.reserved <= held) {
          commit(plan);
          return;
        }
        // Outgrown, new or migrating: all shares together stay within the total.
        const all = store.getAll(heads());
        all.addEventListener("success", () => {
          let total = plan.head.reserved - held;
          for (const other of all.result as unknown[]) total += reservedBytes(other);
          if (total > totalBytes) {
            failure = recoveryCopyFailure("full");
            transaction.abort();
          } else commit(plan);
        });
      };
      if (before || !planFor) {
        write();
        return;
      }
      const count = store.count(heads());
      count.addEventListener("success", () => {
        if (count.result >= MAX_CHECKPOINTS) transaction.abort();
        else write();
      });
    });
  });
}

type CheckpointCopy = Omit<MarkdownDraftCheckpoint, "token">;

/** `attentionMutationId` aside: a document opened from a copy takes it from the copy's intent. */
function sameCopy(stored: CheckpointCopy, copy: CheckpointCopy | undefined): boolean {
  return (
    copy !== undefined &&
    (Object.keys(copy) as (keyof CheckpointCopy)[]).every(
      (field) => field === "attentionMutationId" || copy[field] === (stored[field] ?? null),
    )
  );
}

/** First wait before a failed background copy is tried again, doubling up to the cap. */
export const CHECKPOINT_RETRY_FIRST_MS = 1_000;
export const CHECKPOINT_RETRY_MAX_MS = 30_000;

/** A coalesced recovery copy, never a second publisher of the Markdown file. */
export class MarkdownDraftCheckpointWriter {
  private token: string | undefined;
  private latest: { snapshot: MarkdownPersistenceSnapshot; keep: boolean } | undefined;
  private lastSource: string | undefined;
  private lastBaseline: string | undefined;
  private lastPublication: string | null = null;
  private lastConflict = false;
  private lastIntent: DocumentSaveIntent | null = null;
  private lastAttention: DocumentPersistenceAttention | null = null;
  private lastPublicationAttention: DocumentFilePublicationAttention | null = null;
  private lastOutcome: DocumentPublicationOutcome | null = null;
  private lastAttentionMutationId: string | null = null;
  private lastCurrentMissing = false;
  private lastAuthorizedCurrentReview: DocumentAuthorizedCurrentReview | null;
  private strictReviewWriting = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private writing: Promise<void> | undefined;
  private retired = false;
  /** A stored copy that could not be read: nothing is written until it is accounted for. */
  private blocked: RecoveryCopyFailure | undefined;
  /** The wait before the next background retry; 0 while the last write succeeded. */
  private retryDelay = 0;
  /**
   * The copy this document opened from, until its first change. Storing the same text again would
   * take it from an editor in another window that is still typing.
   */
  private opened: MarkdownDraftCheckpoint | undefined;
  private renameIntent: DocumentRenameIntent | null;
  private readonly genericSaveState: GenericFileSaveCheckpointState | undefined;

  /** Why copies are not being kept, as last reported; null while they are. */
  private status: RecoveryCopyFailureKind | null = null;
  private readonly onStatus: ((status: RecoveryCopyFailureKind | null) => void) | undefined;

  /**
   * `unreadable`: the copy could not be read at open; nothing is written or
   * removed, and each admission rereads it, going on once it is gone or holds
   * nothing. `onStatus`: told once when background copies stop, and once when
   * they resume; strict admissions report to their callers instead.
   */
  constructor(
    private readonly key: string,
    private readonly store: MarkdownDraftCheckpointStore,
    initial?: MarkdownDraftCheckpoint,
    options: {
      readonly unreadable?: RecoveryCopyFailure | undefined;
      readonly onStatus?: (status: RecoveryCopyFailureKind | null) => void;
    } = {},
  ) {
    this.blocked = options.unreadable;
    this.onStatus = options.onStatus;
    this.status = options.unreadable?.kind ?? null;
    this.token = initial?.token;
    this.renameIntent = initial?.renameIntent ?? null;
    this.genericSaveState = initial?.genericSaveState;
    this.lastAuthorizedCurrentReview = initial?.authorizedCurrentReview ?? null;
    this.opened = initial && !checkpointHoldsNothing(initial) ? initial : undefined;
  }

  /**
   * `pendingOnlyForRename`: the document is pending only because a rename holds
   * it. Such a snapshot has nothing to recover and is never written.
   */
  update(snapshot: MarkdownPersistenceSnapshot, pendingOnlyForRename = false): void {
    if (this.retired) return;
    const keep = (snapshot.pending && !pendingOnlyForRename) || this.extensionsHoldRecovery();
    const source = keep ? snapshot.draftSource : undefined;
    const conflict = snapshot.conflict !== null;
    if (
      source === this.lastSource &&
      snapshot.baselineRevision === this.lastBaseline &&
      snapshot.publicationSource === this.lastPublication &&
      conflict === this.lastConflict &&
      snapshot.attention === this.lastAttention &&
      snapshot.publicationIntent?.mutationId === this.lastIntent?.mutationId &&
      snapshot.publicationAttention === this.lastPublicationAttention &&
      snapshot.publicationOutcome === this.lastOutcome &&
      snapshot.attentionMutationId === this.lastAttentionMutationId &&
      snapshot.currentMissing === this.lastCurrentMissing &&
      snapshot.authorizedCurrentReview === this.lastAuthorizedCurrentReview
    )
      return;
    const settled = !keep && (this.lastConflict || this.lastIntent !== null);
    this.lastPublication = snapshot.publicationSource;
    this.lastSource = source;
    this.lastBaseline = snapshot.baselineRevision;
    this.lastConflict = conflict;
    this.lastAttention = snapshot.attention;
    this.lastIntent = snapshot.publicationIntent;
    this.lastPublicationAttention = snapshot.publicationAttention;
    this.lastOutcome = snapshot.publicationOutcome;
    this.lastAttentionMutationId = snapshot.attentionMutationId;
    this.lastCurrentMissing = snapshot.currentMissing;
    this.lastAuthorizedCurrentReview = snapshot.authorizedCurrentReview;
    const opened = this.opened;
    this.opened = undefined;
    if (opened && sameCopy(opened, this.copyOf(snapshot, keep))) return;
    this.latest = { snapshot, keep };
    if (this.blocked) return;
    if (!keep && this.token === undefined && this.writing === undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
      this.latest = undefined;
      this.report(null);
      return;
    }
    // Remove a settled publication or discarded conflict behind any active write.
    // A fresh renderer can reopen it before the next typing deadline.
    if (settled && !this.strictReviewWriting) {
      clearTimeout(this.timer);
      this.timer = undefined;
      void this.drain();
      return;
    }
    // Leading deadline, not an endlessly postponed debounce during typing.
    // After a failure, the next attempt waits out the current backoff.
    if (this.timer === undefined && this.writing === undefined)
      this.timer = setTimeout(
        () => {
          this.timer = undefined;
          void this.drain();
        },
        Math.max(200, this.retryDelay),
      );
  }

  /** Why copies of this file are not being kept, or null while they are. */
  getStatus(): RecoveryCopyFailureKind | null {
    return this.status;
  }

  private report(status: RecoveryCopyFailureKind | null): void {
    // Each refusal counts: what another editor saves after it may be newer.
    if (status === this.status && status !== "owned") return;
    this.status = status;
    try {
      this.onStatus?.(status);
    } catch (error) {
      console.error("Markdown recovery status observer failed:", error);
    }
  }

  /**
   * Says that another editor took this copy as soon as the file is read: what that editor saved
   * must not pass for an ordinary change from outside. Rejects when the copy cannot be read. Waits
   * for the write under way at most, not for those that typing goes on to start.
   */
  async noticeTaken(): Promise<void> {
    await this.writing;
    const token = this.token;
    if (token === undefined) return;
    const stored = await this.store.read(this.key);
    if (stored?.token === token) return;
    // Perhaps this editor's own newer copy. A write that another editor refused says so itself.
    await this.writing;
    if (this.token === token) this.onStatus?.("owned");
  }

  /**
   * The publication admission boundary. Unlike ordinary draft copies, this
   * resolves only after storage has committed the exact intent and its source.
   * A failed CAS or storage transaction must never admit a backend mutation.
   */
  async flushPublication(snapshot: MarkdownPersistenceSnapshot): Promise<void> {
    if (snapshot.publicationIntent === null)
      throw new Error("A publication checkpoint requires an exact save intent.");
    clearTimeout(this.timer);
    this.timer = undefined;
    while (this.writing !== undefined) await this.writing;
    if (this.retired) throw new Error("This file's recovery checkpoint has retired.");
    await this.admitAfterBlocked();
    // Typing may have advanced while an ordinary checkpoint was committing.
    const current = this.latest?.snapshot;
    const publication =
      current?.publicationIntent === snapshot.publicationIntent ? current : snapshot;
    this.latest = undefined;
    await this.persist(publication, true);
    if (this.retired) throw new Error("This file's recovery checkpoint retired during admission.");
  }

  /** A resolved review cannot confirm or settle until its exact phase is durable. */
  async flushAuthorizedCurrentReview(snapshot: MarkdownPersistenceSnapshot): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    while (this.writing !== undefined) await this.writing;
    if (this.retired)
      throw new Error(
        "This file's recovery checkpoint no longer admits reviewed current confirmation.",
      );
    await this.admitAfterBlocked();
    this.latest = undefined;
    this.strictReviewWriting = true;
    try {
      await this.persist(snapshot, snapshot.pending || snapshot.authorizedCurrentReview !== null);
      if (this.retired)
        throw new Error(
          "This file's recovery checkpoint retired during reviewed current admission.",
        );
      this.lastAuthorizedCurrentReview = snapshot.authorizedCurrentReview;
    } finally {
      this.strictReviewWriting = false;
      if (this.latest && !this.retired && !this.blocked && this.timer === undefined)
        this.timer = setTimeout(() => {
          this.timer = undefined;
          void this.drain();
        }, 200);
    }
  }

  /** A rename cannot enter transport until its exact identity is durable. */
  async flushRename(
    snapshot: MarkdownPersistenceSnapshot,
    intent: DocumentRenameIntent,
  ): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    while (this.writing !== undefined) await this.writing;
    if (this.retired)
      throw new Error("This file's recovery checkpoint no longer admits mutations.");
    await this.admitAfterBlocked();
    const previous = this.renameIntent;
    if (
      previous !== null &&
      (previous.mutationId !== intent.mutationId ||
        previous.from.environmentId !== intent.from.environmentId ||
        previous.from.cwd !== intent.from.cwd ||
        previous.from.relativePath !== intent.from.relativePath ||
        previous.destination.environmentId !== intent.destination.environmentId ||
        previous.destination.cwd !== intent.destination.cwd ||
        previous.destination.relativePath !== intent.destination.relativePath ||
        previous.removeEmptyFolders !== intent.removeEmptyFolders ||
        previous.expectedRevision !== intent.expectedRevision ||
        previous.baselineSource !== intent.baselineSource ||
        previous.source !== intent.source ||
        previous.draftSource !== intent.draftSource ||
        (previous.acknowledgement !== undefined &&
          (previous.acknowledgement.destinationRelativePath !==
            intent.acknowledgement?.destinationRelativePath ||
            previous.acknowledgement.revision !== intent.acknowledgement?.revision)))
    )
      throw new Error("A pending rename identity cannot be reused with another intent.");
    if (
      intent.acknowledgement !== undefined &&
      (intent.acknowledgement.destinationRelativePath !== intent.destination.relativePath ||
        intent.acknowledgement.revision !== intent.expectedRevision)
    )
      throw new Error(
        "The rename acknowledgement does not match its frozen destination and revision.",
      );
    this.renameIntent = intent;
    this.latest = undefined;
    try {
      await this.persist(snapshot, true);
    } catch (error) {
      // What is stored still stands: a rename refused here is never sent, and one whose receipt
      // wasn't stored is replayed as it was.
      this.renameIntent = previous;
      throw error;
    }
    if (this.retired)
      throw new Error("This file's recovery checkpoint retired during rename admission.");
  }

  /** Clears only after an authoritative ACK, unchanged refusal, or explicitly reviewed settlement. */
  async clearRename(snapshot: MarkdownPersistenceSnapshot, mutationId: string): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    while (this.writing !== undefined) await this.writing;
    if (this.retired || this.renameIntent?.mutationId !== mutationId)
      throw new Error("The pending rename no longer belongs to this checkpoint writer.");
    await this.admitAfterBlocked();
    const previous = this.renameIntent;
    this.renameIntent = null;
    this.latest = undefined;
    try {
      await this.persist(snapshot, snapshot.pending);
    } catch (error) {
      this.renameIntent = previous;
      throw error;
    }
  }

  private extensionsHoldRecovery(): boolean {
    return (
      this.renameIntent !== null ||
      this.lastAuthorizedCurrentReview !== null ||
      genericStateHoldsRecovery(this.genericSaveState)
    );
  }

  /**
   * The document left this path (a rename). Stops further copies, waits for one
   * already being written, then removes only the copy this writer owns.
   */
  async retire(): Promise<void> {
    if (this.retired) return;
    this.retired = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.latest = undefined;
    while (this.writing !== undefined) await this.writing;
    if (this.blocked || this.token === undefined || this.extensionsHoldRecovery()) return;
    try {
      if (await this.store.replace(this.key, this.token, undefined)) this.token = undefined;
    } catch (error) {
      // The copy stays. If it holds nothing, admission discards it later.
      console.error("Markdown recovery checkpoint could not be removed after a rename:", error);
    }
  }

  /**
   * Rereads a copy that could not be read at open. Admission goes on only once
   * it is gone, or holds nothing and is taken over; otherwise its bytes stay
   * and this rejects with why.
   */
  private async admitAfterBlocked(): Promise<void> {
    if (!this.blocked) return;
    let stored: MarkdownDraftCheckpoint | undefined;
    try {
      stored = await this.store.read(this.key);
    } catch (error) {
      this.blocked = asRecoveryCopyFailure(error);
      this.report(this.blocked.kind);
      throw this.blocked;
    }
    if (this.retired) throw new Error("This file's recovery checkpoint has retired.");
    if (stored !== undefined && !checkpointHoldsNothing(stored)) {
      this.blocked = recoveryCopyFailure("unreviewed");
      this.report(this.blocked.kind);
      throw this.blocked;
    }
    this.blocked = undefined;
    this.token = stored?.token;
    this.report(null);
  }

  private drain(): Promise<void> {
    if (this.writing !== undefined || this.retired || this.blocked || !this.latest)
      return this.writing ?? Promise.resolve();
    const { snapshot, keep } = this.latest;
    this.latest = undefined;
    return this.persist(snapshot, keep).catch((error: unknown) => {
      const streak = this.retryDelay > 0;
      if (!streak) console.error("Markdown recovery checkpoint failed:", error);
      const failure = asRecoveryCopyFailure(error);
      // One storage blip is retried quietly; a refusal that will repeat is reported at once.
      const lasting = failure.kind === "too-large" || failure.kind === "owned";
      if (!this.retired && (streak || lasting)) this.report(failure.kind);
      // Typing or a state change queued while this write was in flight is newer.
      this.scheduleRetry(failure.kind, this.latest?.snapshot !== snapshot);
    });
  }

  /**
   * Retries a failed background copy after a doubling wait, with the newest
   * snapshot. A copy over its budget is not retried unchanged: only a newer
   * snapshot is tried, after the same wait. Retirement and an unread copy stop
   * retries; strict admissions report their own failure.
   */
  private scheduleRetry(kind: RecoveryCopyFailureKind, newer: boolean): void {
    if (
      this.retired ||
      this.blocked ||
      !this.latest ||
      this.writing !== undefined ||
      this.timer !== undefined
    )
      return;
    this.retryDelay =
      this.retryDelay === 0
        ? CHECKPOINT_RETRY_FIRST_MS
        : Math.min(CHECKPOINT_RETRY_MAX_MS, this.retryDelay * 2);
    if (kind === "too-large" && !newer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.drain();
    }, this.retryDelay);
  }

  private copyOf(snapshot: MarkdownPersistenceSnapshot, keep: boolean): CheckpointCopy | undefined {
    return keep || this.extensionsHoldRecovery()
      ? {
          baselineSource: snapshot.baselineSource,
          baselineRevision: snapshot.baselineRevision,
          draftSource: snapshot.draftSource,
          publicationSource: snapshot.publicationSource,
          conflict: snapshot.conflict !== null,
          attention: snapshot.attention,
          publicationIntent: snapshot.publicationIntent,
          publicationAttention: snapshot.publicationAttention,
          publicationOutcome: snapshot.publicationOutcome,
          attentionMutationId: snapshot.attentionMutationId,
          currentMissing: snapshot.currentMissing,
          authorizedCurrentReview: snapshot.authorizedCurrentReview,
          renameIntent: this.renameIntent,
          ...(this.genericSaveState === undefined
            ? {}
            : { genericSaveState: this.genericSaveState }),
        }
      : undefined;
  }

  private persist(snapshot: MarkdownPersistenceSnapshot, keep: boolean): Promise<void> {
    const copy = this.copyOf(snapshot, keep);
    const next = copy && { token: randomUUID(), ...copy };
    const write = Promise.resolve().then(async () => {
      if (this.token !== undefined || next !== undefined) {
        if (!(await this.store.replace(this.key, this.token, next))) {
          // Another editor has the copy. A later try goes on once it is gone or holds nothing.
          const stored = await this.store.read(this.key).catch(() => undefined);
          this.token = stored && checkpointHoldsNothing(stored) ? stored.token : undefined;
          this.report("owned");
          throw recoveryCopyFailure("owned");
        }
        this.token = next?.token;
      }
    });
    // The lane itself never rejects: settle/retire still wait for failed writes.
    // The strict admission caller receives the original rejection.
    this.writing = write.then(
      () => {
        this.writing = undefined;
        this.retryDelay = 0;
        this.report(null);
        if (this.latest && !this.retired && !this.strictReviewWriting) void this.drain();
      },
      () => {
        this.writing = undefined;
        this.latest ??= { snapshot, keep };
      },
    );
    return write;
  }
}
