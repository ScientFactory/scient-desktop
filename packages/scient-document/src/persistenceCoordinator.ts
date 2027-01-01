// oxlint-disable effecttsgo/global-timers -- Framework-neutral persistence lane with an injected transport and deterministic timer tests.
// oxlint-disable effecttsgo/global-date -- Elapsed debounce deadlines share the timer clock, virtualized in deterministic tests.
// oxlint-disable effecttsgo/global-console -- Observer defects must not interrupt publication bookkeeping.
import {
  beginDocumentSave,
  type DocumentExternalConflict,
  type DocumentSaveIntent,
  type DocumentSession,
} from "./session.ts";
import {
  DocumentHistory,
  type DocumentHistoryOptions,
  type DocumentHistoryPlan,
} from "./documentHistory.ts";
import {
  applyExactSourcePatches,
  checkExactSourcePatches,
  composeSourcePatchSequence,
  diffSourceLines,
  diffSourceStrings,
  exactSourcePatches,
  sourcePatchDelta,
  type DocumentSelection,
  type DocumentSourceChange,
  type DocumentSourceChangeSpan,
  type ExactSourcePatch,
} from "./sourceChange.ts";
import {
  applyDocumentSourcePatches,
  DocumentSourcePatchError,
  type DocumentChangeOptions,
  type DocumentSourceEdit,
  type DocumentSourceEditOutcome,
  type DocumentSourcePatch,
} from "./sourcePatch.ts";
import { SourceText } from "./sourceText.ts";

/** The combined source of a three-way merge, plus any format-specific detail. */
export interface DocumentReconciliation {
  readonly source: string;
}

/**
 * A merge that also says how to reach it from the local draft, so a view that
 * shows the draft can apply the outside change in place instead of reloading.
 */
export interface DocumentPatchReconciliation extends DocumentReconciliation {
  /** Changes from the local draft to `source`, in UTF-16 offsets. */
  readonly patches: ReadonlyArray<DocumentSourcePatch>;
}

/** What the session already knows about the local side of a merge. */
export interface DocumentReconcileContext {
  /**
   * Exact changes from `baselineSource` to `draftSource`, read from the
   * session's change log (computed only when read; a line diff when the log no
   * longer reaches back to the baseline).
   */
  readonly localPatches: readonly ExactSourcePatch[];
}

/**
 * Format-specific three-way merge of the acknowledged baseline, the local draft,
 * and verified disk bytes. Returns null when the changes cannot be combined
 * safely, which keeps the explicit conflict choices.
 */
export type ReconcileDocument<R extends DocumentReconciliation> = (
  baselineSource: string,
  draftSource: string,
  diskSource: string,
  context?: DocumentReconcileContext,
) => R | null;

/** What undo or redo did. Nothing changes when `applied` is false. */
export type DocumentHistoryOutcome =
  | {
      readonly applied: true;
      readonly change: DocumentSourceChange;
      /** Where the view that asked should put its selection, in the new source. */
      readonly selection: DocumentSelection | null;
    }
  | {
      readonly applied: false;
      /**
       * `empty`: nothing to undo or redo. `unavailable`: the owner can't take
       * edits now (disposed, held for a rename, pending input). `conflict`: the
       * step no longer matches the source and was dropped. `stale`: the document
       * is no longer at the asked `basedOnVersion`; plan again.
       */
      readonly reason: "empty" | "unavailable" | "conflict" | "stale";
    };

/** How to take an undo or redo step. */
export interface DocumentHistoryStepOptions {
  /** Reported as the change's origin (default "history"). */
  readonly origin?: string;
  /** The version a plan was made at: the step is taken only if the document is still there. */
  readonly basedOnVersion?: number;
}

export type DocumentExternalUpdate<R extends DocumentReconciliation = DocumentReconciliation> =
  R & {
    readonly previousSource: string;
    readonly editVersion: number;
  };
export type PrepareDocumentExternalUpdate<
  R extends DocumentReconciliation = DocumentReconciliation,
> = (update: DocumentExternalUpdate<R>) => (() => void) | "defer" | null;

export type DocumentPersistenceAttention =
  | "recovery_required"
  | "target_changed"
  | "mutation_unavailable"
  | "mutation_intent_conflict"
  | "outcome_unknown";

export type DocumentPersistenceFailureKind =
  | "conflict"
  | "rolled_back"
  | "transient"
  | "operation"
  | "disconnected"
  | "terminal"
  | DocumentPersistenceAttention;

export interface DocumentFilePublicationAttention {
  readonly recoveryId: string;
  readonly mutationId: string;
  readonly retainedPaths: readonly string[];
  readonly message: string;
}

export type DocumentPublicationOutcome = "unchanged" | "retained-attention";

export interface DocumentPersistenceReadResult {
  readonly source: string;
  readonly revision: string;
  readonly missing?: false;
  readonly truncated?: boolean;
  readonly readOnly?: boolean;
  readonly publicationAttention?: DocumentFilePublicationAttention | null;
}

/** Absence is reviewed separately; it is never an empty document baseline. */
export type DocumentPersistenceCurrentReview =
  | DocumentPersistenceReadResult
  | {
      readonly missing: true;
      readonly revision: null;
      readonly publicationAttention?: DocumentFilePublicationAttention | null;
      readonly source?: never;
      readonly truncated?: never;
      readonly readOnly?: never;
    };

/** A native resolution already accepted this exact reviewed revision. */
export interface DocumentAuthorizedCurrentReview {
  readonly recoveryId: string;
  readonly currentRevision: string | null;
}

export interface DocumentPersistenceOptions<
  R extends DocumentReconciliation = DocumentReconciliation,
> {
  readonly source: string;
  readonly revision: string;
  readonly draftSource?: string;
  readonly initialConflict?: DocumentExternalConflict;
  readonly initialAttention?: DocumentPersistenceAttention;
  readonly initialPublication?: DocumentSaveIntent;
  readonly initialAttentionMutationId?: string;
  readonly initialCurrentMissing?: boolean;
  readonly write: (intent: DocumentSaveIntent) => Promise<{ readonly revision: string }>;
  /** Must begin after earlier writes for this file have settled, without a query cache. */
  readonly read: () => Promise<DocumentPersistenceReadResult>;
  readonly readForReview?: () => Promise<DocumentPersistenceCurrentReview>;
  readonly classifyFailure: (error: unknown) => DocumentPersistenceFailureKind;
  readonly describeOutcome?: (error: unknown) => DocumentPublicationOutcome | null;
  readonly resolve?: (input: {
    readonly recoveryId: string;
    readonly currentRevision: string | null;
  }) => Promise<{ readonly revision: string | null }>;
  /** Strict journal CAS, for both authorization admission and accepted confirmation settlement. */
  readonly persistAuthorizedCurrentReview?: (
    snapshot: DocumentPersistenceSnapshot,
  ) => Promise<void>;
  /** The format's merge strategy for verified divergence between draft and disk. */
  readonly reconcile: ReconcileDocument<R>;
  /** When a change elsewhere can't be merged, save this text and offer the other one back. */
  readonly keepLocalOverConflicts?: boolean;
  /**
   * A save from an earlier session that is refused goes to the person whenever their text and the
   * file differ, even if the file is back to what that save started from.
   */
  readonly reviewsReplayedSave?: boolean;
  readonly debounceMs?: number;
  readonly maxWaitMs?: number;
  readonly retryDelaysMs?: readonly number[];
  readonly prepareExternalUpdate?: PrepareDocumentExternalUpdate<R>;
  /**
   * A view holds input it has not handed over. A change elsewhere then waits
   * for `resumeExternalUpdates` instead of replacing the document under it.
   */
  readonly holdsUnpublishedInput?: () => boolean;
  /**
   * Keep the change log, undo history and draft text index (default true).
   * Formats whose editors own their history turn this off: edits then pay for
   * no diff, step or log, and the history members report nothing.
   */
  readonly trackSourceChanges?: boolean;
  /** Grouping and bounds of the document's undo history. */
  readonly history?: DocumentHistoryOptions;
  /** Bounds of the change log views catch up from (entries, UTF-16 code units). */
  readonly changeLog?: { readonly maxEntries?: number; readonly maxChars?: number };
  /** Clock for history grouping; tests pass a virtual one. */
  readonly now?: () => number;
}

/** The options a coordinator calls to reach the file. */
type DocumentPersistenceIo<R extends DocumentReconciliation> = Pick<
  DocumentPersistenceOptions<R>,
  | "write"
  | "read"
  | "readForReview"
  | "classifyFailure"
  | "describeOutcome"
  | "resolve"
  | "persistAuthorizedCurrentReview"
>;

/** How long a failed save waits before going again; the last delay repeats. */
const SAVE_RETRY_DELAYS_MS = [250, 1_000, 3_000, 10_000, 30_000];
const KEEP_LOCAL_RETRY_MS = 10_000;
/** Tries that stay out of sight, since a brief hold usually passes. */
const QUIET_SAVE_RETRIES = 3;

export interface DocumentPersistenceSnapshot extends DocumentSession {
  readonly transitionVersion: number;
  /** Exact owned attempt, retained while its publication may be ambiguous. */
  readonly publicationSource: string | null;
  readonly publicationIntent: DocumentSaveIntent | null;
  /** Includes an ambiguous attempt even if the user has undone back to the old baseline. */
  readonly pending: boolean;
  readonly inFlight: boolean;
  /** Includes a queued read waiting for reconnect or another owned operation. */
  readonly reading: boolean;
  readonly retrying: boolean;
  /** A project flush stopped here: saving waits for the next edit or explicit save. */
  readonly savePaused: boolean;
  readonly error: unknown | null;
  /** Terminal mutation outcome; no watcher, equal read, or reconnect may dismiss it. */
  readonly attention: DocumentPersistenceAttention | null;
  readonly publicationAttention: DocumentFilePublicationAttention | null;
  readonly publicationOutcome: DocumentPublicationOutcome | null;
  readonly attentionMutationId: string | null;
  readonly authorizedCurrentReview: DocumentAuthorizedCurrentReview | null;
  readonly currentMissing: boolean;
  /** The last explicitly discarded local draft remains recoverable in this renderer. */
  readonly recoverySource: string | null;
  /** `recoverySource` is what was on disk when this text was saved over it. */
  readonly recoveryFromElsewhere: boolean;
  /** This draft is from an earlier session or waited for another editor, and the file has changed. */
  readonly restoredDraft: boolean;
  readonly editingBlocked: boolean;
  /** The document's one history has a step to undo or redo. */
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

type ReadPurpose =
  | { readonly type: "freshness" }
  | { readonly type: "verify" }
  | {
      readonly type: "local";
      /** Hand over keystrokes typed during the read before saving the kept draft. */
      readonly prepareDraft?: (() => boolean) | undefined;
      readonly expectedRevision: string;
    }
  | {
      readonly type: "disk";
      readonly editVersion: number;
      readonly expectedRevision?: string | undefined;
    }
  | {
      readonly type: "retained";
      readonly recoveryId: string;
      readonly currentRevision: string | null;
      readonly editVersion: number;
    };

interface ReadRequest {
  readonly purpose: ReadPurpose;
  readonly resolve?: (accepted: boolean) => void;
}

interface ActiveRead {
  readonly id: number;
  readonly request: ReadRequest;
  readonly generation: number;
  readonly editVersion: number;
  readonly externalUpdatesGeneration: number;
}

/**
 * One publication owner for one renderer/file identity. Views lease this owner;
 * they do not own its lifetime. Cached previews and watcher events are never
 * evidence that a write completed. Only matching command results and ordered
 * reads may move the baseline.
 */
export class DocumentPersistenceCoordinator<
  R extends DocumentReconciliation = DocumentReconciliation,
> {
  private readonly options: DocumentPersistenceOptions<R>;
  private snapshot: DocumentPersistenceSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly waiters = new Set<(saved: boolean) => void>();
  /** Flushes waiting that end on a conflict rather than keep the local text over it. */
  private conflictStops = 0;
  /**
   * A flush that stops on a conflict ended on one, or on this failure. Nothing is written until
   * a local edit or an ordinary save, which `retry` is after a failure: reads, timers and
   * reconnects don't count.
   */
  private stopped: { readonly error: unknown } | null = null;
  private writeOperation: { readonly id: number; readonly intent: DocumentSaveIntent } | null =
    null;
  private ambiguousIntent: DocumentSaveIntent | null = null;
  private readOperation: ActiveRead | null = null;
  private readRequest: ReadRequest | null = null;
  private verificationNeeded = false;
  private nextOperationId = 1;
  private requestedGeneration = 0;
  private reconciledGeneration = 0;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private dirtySince: number | null = null;
  /**
   * Failures of the save that is due, including of the read that checks the file before it goes
   * again. Only a save that landed, nothing left to save, a reconnect or `retry` starts it over:
   * a read that worked says nothing about the write.
   */
  private saveFailures = 0;
  /** Failures in a row of a read that belongs to no save. */
  private readFailures = 0;
  private readonly disconnectedError = new Error(
    "Connection unavailable; your local edits remain open.",
  );
  private connected = true;
  private disposed = false;
  private renameHold: object | null = null;
  private renameRelease: (() => void) | null = null;
  /** Where saves and reads go; replaced only by the holder of a rename. */
  private io: DocumentPersistenceIo<R>;
  private publicationUncertain = false;
  /**
   * A save, or the check before it, failed and goes again, whatever its error shows. Ends
   * when a write starts, nothing is left to save, or saving stops for the person (`publish`).
   */
  private saveDue = false;
  private keepingLocal = false;
  /** The person's text was kept over the version now the baseline, and the save is still due. */
  private replacesOther = false;
  /**
   * The text this document took over from a recovery copy, until it is saved or chosen here.
   * `lost` once another editor has that copy: the text is then theirs to save, so it counts as
   * the baseline, and only what was typed on it here is still unsaved.
   */
  private restored: { readonly source: string; readonly lost: boolean } | null = null;
  /**
   * Another editor held the recovery copy while this text was unsaved, or the person was asked
   * about it and kept it. What is on disk may be newer, so a conflict asks the person. Ends when a
   * save from here lands or nothing is left to save.
   */
  private waited = false;
  /** The version on disk the person chose to keep this unsaved draft over. */
  private keptOver: string | null = null;
  /** The last try to keep the person's text didn't work, and another is due. */
  private keepLocalRetry: ReturnType<typeof setTimeout> | null = null;
  /**
   * The last save that failed without saying what happened, so its bytes may be on disk. Only a
   * later save that lands settles it: a read can run ahead of a save still on its way.
   */
  private mayHaveLanded: DocumentSaveIntent | null = null;
  private reconciliationCount = 0;
  private reconciliationDeferred = false;
  /** The newer file that waits for input a view holds. */
  private readBehindInput: DocumentPersistenceReadResult | null = null;
  private missingCreationHold = false;
  /** What the last failed read threw. Only another read can clear this failure. */
  private readFailure: unknown = null;
  private readonly externalUpdateHolds = new Set<object>();
  private externalUpdatesGeneration = 0;
  private readonly history: DocumentHistory;
  /** Accepted changes, oldest first, bounded; views catch up from it. */
  private changeLog: DocumentSourceChange[] = [];
  private changeLogChars = 0;
  private readonly changeListeners = new Set<(change: DocumentSourceChange) => void>();
  /** Changes not yet announced, oldest first; announced before snapshot listeners run. */
  private readonly announcing: DocumentSourceChange[] = [];
  /** A change listener is running: a change it causes waits its turn, in version order. */
  private announcingNow = false;
  private readonly tracking: boolean;
  /** The change the next version step records, set by the operation making it. */
  private nextChange: {
    readonly patches: readonly ExactSourcePatch[] | null;
    readonly origin: string;
    readonly kind: DocumentSourceChange["kind"];
  } | null = null;
  private draftText: { readonly version: number; readonly text: SourceText } | null = null;
  /** The version whose draft is the baseline's text, when the log can say. */
  private baselineVersion: number | null = null;
  /** Set by a save receipt just before the baseline moves to that save's text. */
  private confirmedBaselineVersion: number | null | undefined = undefined;
  /** Publication intents this owner made from its own versions. */
  private readonly issuedIntents = new WeakSet<DocumentSaveIntent>();

  /**
   * Keep pending input outside the accepted source safe from refreshes. Accepted
   * writes already in flight can acknowledge, but new operations wait for every
   * holder. Existing files require an ordered reread; reviewed absence remains
   * pending and can only be recreated through an exclusive new intent.
   */
  suspendExternalUpdates(): () => void {
    if (this.disposed) return () => {};
    const hold = {};
    this.externalUpdateHolds.add(hold);
    this.externalUpdatesGeneration += 1;
    this.clearDebounce();
    this.publish();
    return () => {
      if (this.disposed || !this.externalUpdateHolds.delete(hold)) return;
      this.externalUpdatesGeneration += 1;
      if (this.externalUpdateHolds.size === 0 && this.snapshot.attention === null) {
        this.requestedGeneration += 1;
        if (!this.snapshot.currentMissing) {
          this.verificationNeeded = true;
          this.readRequest ??= { purpose: { type: "verify" } };
        }
      }
      this.publish();
      this.drive();
    };
  }

  resumeExternalUpdates(): void {
    if (!this.reconciliationDeferred || this.disposed) return;
    this.reconciliationDeferred = false;
    const disk = this.readBehindInput;
    this.readBehindInput = null;
    // Someone who goes on typing holds input again before another read is back, so what waited is
    // looked at now. The file is still read again before the next save.
    if (disk !== null && this.externalUpdateHolds.size === 0 && this.renameHold === null)
      this.acceptRead(disk, { type: "verify" });
    this.verificationNeeded = true;
    this.drive();
  }

  constructor(options: DocumentPersistenceOptions<R>) {
    this.options = options;
    this.io = options;
    this.history = new DocumentHistory(options.history);
    this.tracking = options.trackSourceChanges !== false;
    this.ambiguousIntent = options.initialPublication ?? null;
    this.publicationUncertain = this.ambiguousIntent !== null;
    this.mayHaveLanded = this.ambiguousIntent;
    this.missingCreationHold =
      options.initialCurrentMissing === true && this.ambiguousIntent === null;
    const draftSource = options.draftSource ?? options.source;
    this.snapshot = {
      mode: "write",
      baselineSource: options.source,
      baselineRevision: options.revision,
      draftSource,
      editVersion: Math.max(
        draftSource === options.source ? 0 : 1,
        (options.initialPublication?.editVersion ?? 0) +
          (options.initialPublication && draftSource !== options.initialPublication.source ? 1 : 0),
      ),
      confirmedEditVersion: 0,
      conflict: options.initialConflict ?? null,
      currentMissing: options.initialCurrentMissing === true,
      transitionVersion: 0,
      publicationSource: options.initialPublication?.source ?? null,
      publicationIntent: options.initialPublication ?? null,
      pending:
        draftSource !== options.source ||
        options.initialConflict !== undefined ||
        options.initialAttention !== undefined ||
        options.initialCurrentMissing === true ||
        options.initialPublication !== undefined,
      inFlight: false,
      reading: false,
      retrying: false,
      savePaused: false,
      error: options.initialAttention
        ? new Error("A previous file mutation requires attention. Review the retained versions.")
        : null,
      attention: options.initialAttention ?? null,
      publicationAttention: null,
      publicationOutcome: null,
      attentionMutationId:
        options.initialAttentionMutationId ?? options.initialPublication?.mutationId ?? null,
      authorizedCurrentReview: null,
      recoverySource: null,
      recoveryFromElsewhere: false,
      restoredDraft:
        (options.keepLocalOverConflicts === true || options.reviewsReplayedSave === true) &&
        options.initialConflict !== undefined,
      editingBlocked: false,
      canUndo: false,
      canRedo: false,
    };
    if (draftSource === options.source) this.baselineVersion = this.snapshot.editVersion;
    if (draftSource !== options.source || this.ambiguousIntent !== null)
      this.restored = { source: draftSource, lost: false };
    if (this.snapshot.pending) this.scheduleDraft();
  }

  getSnapshot = (): DocumentPersistenceSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /**
   * Reject stale full-document projections instead of silently replacing newer
   * edits. The smallest patch is derived from the strings; prefer `applyEdit`
   * when the caller already knows its patches.
   */
  change(
    source: string,
    basedOnVersion = this.snapshot.editVersion,
    options: DocumentChangeOptions = {},
  ): boolean {
    if (this.disposed || this.renameHold !== null || basedOnVersion !== this.snapshot.editVersion)
      return false;
    if (source === this.snapshot.draftSource) return true;
    this.commitLocal(
      source,
      this.tracking ? diffSourceStrings(this.snapshot.draftSource, source) : null,
      options,
      "edit",
    );
    return true;
  }

  /**
   * Take one planned edit. It becomes the working source only when it was
   * planned against the current working source and every patch is safe;
   * otherwise nothing changes and the reason is returned. The patches are
   * recorded as they are: no whole-source diff.
   */
  applyEdit(edit: DocumentSourceEdit): DocumentSourceEditOutcome {
    const plan = this.prepareEdit(edit);
    if (!plan.accepted) return plan;
    return this.commitEdit(plan.source, plan.patches, edit);
  }

  /**
   * Apply an edit and its companion edits to independent working documents.
   * Validate the complete batch first, then install every snapshot before
   * notifying any observer or starting any write. The receipt is for the
   * first (requesting) document. Disk publication remains per document.
   */
  static applyEditBatch<R extends DocumentReconciliation>(
    edits: readonly { coordinator: DocumentPersistenceCoordinator<R>; edit: DocumentSourceEdit }[],
  ): DocumentSourceEditOutcome {
    if (!edits.length || new Set(edits.map(({ coordinator }) => coordinator)).size !== edits.length)
      return { accepted: false, reason: "unavailable" };
    // Sample injectable clocks before validation. No host callbacks are
    // allowed between validating the first version and installing the last.
    const timed = edits.map(({ coordinator, edit }) => ({
      coordinator,
      edit,
      time: coordinator.options.now?.() ?? Date.now(),
    }));
    const plans = [];
    for (const { coordinator, edit, time } of timed) {
      const plan = coordinator.prepareEdit(edit);
      if (!plan.accepted) return plan;
      plans.push({ coordinator, edit, time, ...plan });
    }
    const results = plans.map(({ coordinator, source, patches, edit, time }) =>
      coordinator.commitEdit(source, patches, edit, { time }),
    );
    for (const [i, { coordinator, edit }] of plans.entries()) {
      if (results[i]!.version === edit.basedOnVersion) continue;
      coordinator.notifyObservers();
      coordinator.scheduleDraft();
    }
    return results[0]!;
  }

  private prepareEdit(
    edit: DocumentSourceEdit,
  ):
    | { accepted: true; source: string; patches: ExactSourcePatch[] | null }
    | Extract<DocumentSourceEditOutcome, { accepted: false }> {
    if (this.disposed || this.renameHold !== null)
      return { accepted: false, reason: "unavailable" };
    if (edit.basedOnVersion !== this.snapshot.editVersion)
      return { accepted: false, reason: "version" };
    let patches: ExactSourcePatch[] | null = null;
    let source: string;
    try {
      if (this.tracking) {
        patches = exactSourcePatches(this.snapshot.draftSource, edit.patches);
        source = applyExactSourcePatches(this.snapshot.draftSource, patches);
      } else source = applyDocumentSourcePatches(this.snapshot.draftSource, edit.patches);
    } catch (error) {
      if (error instanceof DocumentSourcePatchError)
        return { accepted: false, reason: error.problem };
      throw error;
    }
    return { accepted: true, source, patches };
  }

  private commitEdit(
    source: string,
    patches: ExactSourcePatch[] | null,
    edit: DocumentSourceEdit,
    batch?: { time: number },
  ): Extract<DocumentSourceEditOutcome, { accepted: true }> {
    if (patches?.length === 0 || source === this.snapshot.draftSource)
      return { accepted: true, version: this.snapshot.editVersion, change: null };
    const { version, change } = this.commitLocal(source, patches, edit, "edit", batch);
    return { accepted: true, version, change };
  }

  /** Every accepted local source change: user edits, undo, redo and restores. */
  private commitLocal(
    source: string,
    patches: readonly ExactSourcePatch[] | null,
    options: DocumentChangeOptions,
    kind: "edit" | "undo" | "redo",
    batch?: { time: number },
  ): { readonly version: number; readonly change: DocumentSourceChange | null } {
    this.releaseStop();
    const origin = options.origin ?? (kind === "edit" ? "edit" : "history");
    if (patches === null) {
      // Untracked: the format's own editor keeps history; nothing to record.
    } else if (kind === "edit")
      this.history.record(patches, {
        origin,
        ...(options.history === undefined ? {} : { mode: options.history }),
        ...(options.selectionBefore === undefined
          ? {}
          : { selectionBefore: options.selectionBefore }),
        ...(options.selectionAfter === undefined ? {} : { selectionAfter: options.selectionAfter }),
        time: batch?.time ?? this.options.now?.() ?? Date.now(),
      });
    else if (kind === "undo") this.history.commitUndo();
    else this.history.commitRedo();
    this.nextChange = { patches, origin, kind };
    const version = this.snapshot.editVersion + 1;
    // Recorded before any observer runs, so an edit an observer makes cannot change it.
    const change = this.update(
      {
        draftSource: source,
        editVersion: this.snapshot.editVersion + 1,
        // Editing on means this text was kept; the other stays in the file's history.
        ...(this.snapshot.recoveryFromElsewhere
          ? { recoverySource: null, recoveryFromElsewhere: false }
          : {}),
        restoredDraft: this.waited && this.snapshot.restoredDraft,
      },
      !!batch,
    );
    if (!batch) this.scheduleDraft();
    return { version, change };
  }

  /** Undo the document's last step, whichever view made it. */
  undo(options: DocumentHistoryStepOptions = {}): DocumentHistoryOutcome {
    return this.step("undo", options);
  }

  redo(options: DocumentHistoryStepOptions = {}): DocumentHistoryOutcome {
    return this.step("redo", options);
  }

  /**
   * The step `undo` would take now, at the current version; nothing moves. Null when there is
   * none or the document can't take one. Taken later with its `basedOnVersion`, it is exactly
   * this step: the stacks change only with the version.
   */
  planUndo(): DocumentHistoryPlan | null {
    const next = this.nextStep("undo");
    return "plan" in next ? next.plan : null;
  }

  planRedo(): DocumentHistoryPlan | null {
    const next = this.nextStep("redo");
    return "plan" in next ? next.plan : null;
  }

  /** Disposed, held for a rename, or a format whose own editor keeps history. */
  private get historyUnavailable(): boolean {
    return this.disposed || this.renameHold !== null || !this.tracking;
  }

  /** The step to take, checked against the current source. */
  private nextStep(
    kind: "undo" | "redo",
  ):
    | { readonly plan: DocumentHistoryPlan }
    | { readonly reason: "empty" | "unavailable" | "conflict" } {
    if (this.historyUnavailable) return { reason: "unavailable" };
    const step = kind === "undo" ? this.history.planUndo() : this.history.planRedo();
    if (step === null) return { reason: "empty" };
    try {
      checkExactSourcePatches(this.snapshot.draftSource, step.patches);
    } catch (error) {
      if (!(error instanceof DocumentSourcePatchError)) throw error;
      // The history no longer describes this source. Never apply a guessed inverse.
      this.history.clear();
      this.publish();
      return { reason: "conflict" };
    }
    return { plan: { basedOnVersion: this.snapshot.editVersion, ...step } };
  }

  private step(kind: "undo" | "redo", options: DocumentHistoryStepOptions): DocumentHistoryOutcome {
    if (this.historyUnavailable) return { applied: false, reason: "unavailable" };
    if (
      options.basedOnVersion !== undefined &&
      options.basedOnVersion !== this.snapshot.editVersion
    )
      return { applied: false, reason: "stale" };
    const next = this.nextStep(kind);
    if (!("plan" in next)) return { applied: false, reason: next.reason };
    const { patches, selection } = next.plan;
    const source = applyExactSourcePatches(this.snapshot.draftSource, patches);
    const { change } = this.commitLocal(
      source,
      patches,
      { origin: options.origin ?? "history" },
      kind,
    );
    return { applied: true, change: change!, selection };
  }

  /** A view switch or other boundary: the next edit starts a new undo step. Never an edit. */
  closeHistoryGroup(): void {
    this.history.closeGroup();
  }

  /** Called synchronously for every accepted change, before snapshot subscribers. */
  subscribeChanges = (listener: (change: DocumentSourceChange) => void): (() => void) => {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  };

  /**
   * The exact change from `version` to the current version, composed from the
   * log. Null when the log no longer reaches back to `version` (resync from
   * `draftSource`).
   */
  getChangesSince(version: number): DocumentSourceChangeSpan | null {
    return this.changesBetween(version, this.snapshot.editVersion);
  }

  private changesBetween(version: number, current: number): DocumentSourceChangeSpan | null {
    if (version === current) return { fromVersion: version, toVersion: version, patches: [] };
    if (version > current) return null;
    const first = this.changeLog.findIndex((change) => change.fromVersion === version);
    if (first < 0) return null;
    const steps: (readonly ExactSourcePatch[])[] = [];
    let at = version;
    for (let index = first; index < this.changeLog.length && at !== current; index += 1) {
      const change = this.changeLog[index]!;
      if (change.fromVersion !== at) return null;
      steps.push(change.patches);
      at = change.toVersion;
    }
    if (at !== current) return null;
    return { fromVersion: version, toVersion: current, patches: composeSourcePatchSequence(steps) };
  }

  /** The current draft as indexed pieces, kept up to date by applying logged patches. */
  getDraftText(): SourceText {
    const { editVersion, draftSource } = this.snapshot;
    const cached = this.draftText;
    if (cached?.version === editVersion) return cached.text;
    const span = cached === null ? null : this.getChangesSince(cached.version);
    const text =
      span !== null &&
      cached !== null &&
      cached.text.length + sourcePatchDelta(span.patches) === draftSource.length
        ? cached.text.apply(span.patches, draftSource)
        : SourceText.from(draftSource);
    this.draftText = { version: editVersion, text };
    return text;
  }

  /** Local changes from the baseline to the draft, from the log when it reaches back. */
  private localPatches(
    baselineSource: string,
    draftSource: string,
    baselineVersion: number | null,
    draftVersion: number,
  ): readonly ExactSourcePatch[] {
    if (baselineVersion !== null) {
      const span = this.changesBetween(baselineVersion, draftVersion);
      if (
        span !== null &&
        baselineSource.length + sourcePatchDelta(span.patches) === draftSource.length
      )
        return span.patches;
    }
    return diffSourceLines(baselineSource, draftSource);
  }

  noteFreshnessHint(_reason?: string): void {
    if (this.disposed) return;
    // A file that couldn't be read may be back, so this does what Try again does.
    // A failed save stays as it is: only the person can decide about that one.
    if (this.snapshot.error !== null && this.snapshot.error === this.readFailure) {
      void this.refresh();
      return;
    }
    this.requestedGeneration += 1;
    this.drive();
  }

  /**
   * Another editor has the recovery copy, so saves here wait for it. A draft that came from that
   * copy is theirs to save: the next read follows the file, keeping only what was typed here.
   */
  yieldToOtherEditor(): void {
    this.waited = this.snapshot.pending;
    if (this.disposed || this.restored === null || this.restored.lost) return;
    this.restored = { ...this.restored, lost: true };
    this.baselineVersion = null;
    // A save that came with the copy is theirs to settle too.
    this.publicationUncertain = false;
    if (this.ambiguousIntent === this.options.initialPublication) this.ambiguousIntent = null;
    if (this.mayHaveLanded === this.options.initialPublication) this.mayHaveLanded = null;
    // An error left from that conflict would stop the read.
    this.update({ conflict: null, restoredDraft: false, error: null });
    this.drive();
  }

  private endWait(): void {
    this.waited = false;
    this.keptOver = null;
  }

  private releaseStop(): void {
    if (this.stopped === null) return;
    if (this.snapshot.error === this.stopped.error)
      this.snapshot = { ...this.snapshot, error: null };
    this.stopped = null;
    this.saveDue = true;
  }

  /**
   * A project flush with stopOnConflict ends at the first conflict or failed save.
   * Leave its draft and publication intent for the next ordinary save or edit.
   */
  flushNow(options: { readonly stopOnConflict?: boolean } = {}): Promise<boolean> {
    if (!options.stopOnConflict && this.stopped !== null) {
      this.releaseStop();
      this.publish();
    }
    if (
      this.disposed ||
      this.externalUpdateHolds.size > 0 ||
      this.conflictWaits ||
      this.snapshot.attention !== null ||
      this.missingCreationHold ||
      this.stopped !== null ||
      (this.snapshot.error !== null && !this.saveDue)
    ) {
      return Promise.resolve(false);
    }
    this.clearDebounce();
    // Saving by hand doesn't wait out the delay of a failed save.
    if (this.retryTimer !== null || this.snapshot.error !== null) {
      this.clearRetry();
      this.update({ error: null });
    }
    if (options.stopOnConflict) this.conflictStops += 1;
    return new Promise((resolve) => {
      this.waiters.add(
        options.stopOnConflict
          ? (saved) => {
              resolve(saved);
              this.conflictStops -= 1;
            }
          : resolve,
      );
      this.keepLocalOverConflict();
      this.drive();
      this.settleWaiters();
    });
  }

  /** A distinct user action recreates reviewed absence with an exclusive new intent. */
  recreateMissingCurrent(): Promise<boolean> {
    if (
      !this.snapshot.currentMissing ||
      this.disposed ||
      this.snapshot.attention !== null ||
      this.snapshot.error !== null ||
      this.externalUpdateHolds.size > 0 ||
      this.renameHold !== null ||
      this.ambiguousIntent !== null ||
      this.writeOperation !== null ||
      this.readOperation !== null ||
      !this.connected
    )
      return Promise.resolve(false);
    this.restored = null;
    this.missingCreationHold = false;
    this.verificationNeeded = false;
    this.update({ editVersion: this.snapshot.editVersion + 1 });
    return this.flushNow();
  }

  retry(): Promise<boolean> {
    if (this.disposed || this.snapshot.conflict !== null || this.snapshot.attention !== null)
      return Promise.resolve(false);
    this.saveFailures = 0;
    this.readFailures = 0;
    this.clearRetry();
    if (this.verificationNeeded) this.readRequest = { purpose: { type: "verify" } };
    this.update({ error: null });
    return this.flushNow();
  }

  async refresh(): Promise<boolean> {
    if (this.disposed || this.snapshot.attention !== null) return false;
    this.requestedGeneration += 1;
    // A requested refresh may verify a blocked lane, but cannot trust query data.
    if (this.snapshot.conflict !== null || this.snapshot.error !== null) {
      this.clearRetry();
      this.update({ error: null });
      return this.requestRead({ type: "verify" });
    }
    this.drive();
    return this.flushNow();
  }

  /**
   * A held external mutation failed without a confirmed success acknowledgement. A rename's lost
   * answer stays with its id, for replay. Otherwise the file says what stands.
   */
  noteMutationFailure(_error: unknown, mutationId?: string): void {
    if (this.disposed) return;
    if (mutationId !== undefined) {
      this.update({ attentionMutationId: mutationId });
      return;
    }
    this.verificationNeeded = true;
    this.publish();
    this.drive();
  }

  private observePublicationAttention(attention: DocumentFilePublicationAttention): void {
    if (this.disposed) return;
    this.clearDebounce();
    this.clearRetry();
    this.verificationNeeded = false;
    this.update({
      attention: "recovery_required",
      publicationAttention: attention,
      publicationOutcome: "retained-attention",
      attentionMutationId: attention.mutationId,
      authorizedCurrentReview: null,
      error: new Error(attention.message),
    });
  }

  /** Accept reviewed current bytes only after the server durably authorizes the exact revision. */
  resolveRetainedAttention(recoveryId: string, currentRevision: string | null): Promise<boolean> {
    const attention = this.snapshot.publicationAttention;
    const authorized = this.snapshot.authorizedCurrentReview;
    if (
      this.disposed ||
      this.snapshot.attention === null ||
      (attention !== null && attention.recoveryId !== recoveryId) ||
      this.io.resolve === undefined ||
      this.io.persistAuthorizedCurrentReview === undefined ||
      (authorized !== null &&
        (authorized.recoveryId !== recoveryId || authorized.currentRevision !== currentRevision)) ||
      this.externalUpdateHolds.size > 0 ||
      this.renameHold !== null ||
      !this.connected
    )
      return Promise.resolve(false);
    return this.requestRead({
      type: "retained",
      recoveryId,
      currentRevision,
      editVersion: this.snapshot.editVersion,
    });
  }

  async resolveWithLocal(
    expectedPresentedRevision: string,
    prepareDraft?: () => boolean,
  ): Promise<boolean> {
    if (
      this.disposed ||
      this.snapshot.attention !== null ||
      this.snapshot.conflict?.externalRevision !== expectedPresentedRevision
    ) {
      return false;
    }
    this.restored = null;
    this.waited = false;
    const accepted = await this.requestRead({
      type: "local",
      prepareDraft,
      expectedRevision: expectedPresentedRevision,
    });
    return accepted ? this.flushNow() : false;
  }

  resolveWithDisk(expectedRevision?: string): Promise<boolean> {
    if (this.disposed || this.snapshot.attention !== null || this.snapshot.conflict === null)
      return Promise.resolve(false);
    if (
      expectedRevision !== undefined &&
      this.snapshot.conflict.externalRevision !== expectedRevision
    )
      return Promise.resolve(false);
    return this.requestRead({
      type: "disk",
      editVersion: this.snapshot.editVersion,
      expectedRevision,
    });
  }

  restoreRecovery(): boolean {
    const source = this.snapshot.recoverySource;
    if (source === null) return false;
    const previousDraft = this.snapshot.draftSource;
    if (!this.change(source, this.snapshot.editVersion, { origin: "recovery", history: "new" }))
      return false;
    // Restoring is itself reversible, even after further edits to the disk
    // version. External projection replacement need not retain editor history.
    if (source !== previousDraft) this.update({ recoverySource: previousDraft });
    return true;
  }

  /**
   * A draft restored from an earlier session, or that `waited`, stays in its checkpoint until the
   * person chooses: it is no one's action now, and only they know which text they want.
   */
  private get conflictWaits(): boolean {
    return (
      this.snapshot.conflict !== null &&
      (!this.options.keepLocalOverConflicts ||
        this.conflictStops > 0 ||
        this.stopped !== null ||
        this.keepLocalRetry !== null ||
        this.snapshot.restoredDraft)
    );
  }

  /** Settles a restored draft: on with it, or back to the file with it offered for now. */
  resolveRestoredDraft(choice: "keep" | "file"): Promise<boolean> {
    if (!this.snapshot.restoredDraft) return Promise.resolve(false);
    if (!this.options.keepLocalOverConflicts) {
      const revision = this.snapshot.conflict?.externalRevision;
      if (revision === undefined) return Promise.resolve(false);
      return choice === "keep" ? this.resolveWithLocal(revision) : this.resolveWithDisk(revision);
    }
    if (choice === "keep") {
      this.restored = null;
      // The choice is about the version shown; any other is asked about again.
      this.waited = true;
      this.keptOver = this.snapshot.conflict?.externalRevision ?? null;
      if (this.keepLocalRetry !== null) clearTimeout(this.keepLocalRetry);
      this.keepLocalRetry = null;
      this.update({ restoredDraft: false });
      return this.flushNow();
    }
    // The draft stays protected until the file has really taken over.
    return this.resolveWithDisk().then((used) => {
      if (used) this.update({ restoredDraft: false });
      return used;
    });
  }

  /** The person's text wins. What it replaces is kept by the server and offered back here. */
  private keepLocalOverConflict(): void {
    const conflict = this.snapshot.conflict;
    if (
      (!this.options.keepLocalOverConflicts && !this.options.reviewsReplayedSave) ||
      conflict === null ||
      this.snapshot.restoredDraft ||
      this.keepingLocal
    )
      return;
    // A save replayed from an earlier session is no one's action now either.
    if (
      (this.waited && conflict.externalRevision !== this.keptOver) ||
      (this.restored?.source === this.snapshot.draftSource &&
        this.mayHaveLanded === this.options.initialPublication)
    ) {
      // The read that found the conflict worked, so any error left is from the save that stopped.
      this.update({ restoredDraft: true, error: null });
      return;
    }
    if (!this.options.keepLocalOverConflicts) return;
    if (this.conflictStops > 0 || this.stopped !== null || this.keepLocalRetry !== null) return;
    this.keepingLocal = true;
    const read = this.requestRead({ type: "local", expectedRevision: conflict.externalRevision });
    void read.then((kept) => {
      this.keepingLocal = false;
      if (this.disposed) return;
      if (kept) {
        this.replacesOther = this.snapshot.draftSource !== this.snapshot.baselineSource;
        void this.flushNow();
        return;
      }
      // Nothing was replaced. A file that can't be, for now, is said out loud and tried later.
      this.keepLocalRetry = setTimeout(() => {
        this.keepLocalRetry = null;
        if (this.disposed) return;
        if (this.snapshot.conflict !== null) this.update({ error: null });
        this.keepLocalOverConflict();
      }, KEEP_LOCAL_RETRY_MS);
      if (this.snapshot.conflict !== null)
        this.update({
          error: this.snapshot.error ?? new Error("The file changed and couldn't be replaced."),
        });
    });
  }

  /** A successful rename must move exactly the clean bytes the user named. */
  holdForRename(): (() => void) | null {
    if (
      this.disposed ||
      this.externalUpdateHolds.size > 0 ||
      this.snapshot.pending ||
      this.snapshot.error !== null ||
      this.snapshot.conflict !== null ||
      this.readOperation !== null ||
      this.readRequest !== null
    )
      return null;
    return this.takeRenameHold();
  }

  /** Replays only a separately journaled namespace intent, never a save intent. */
  holdForRecoveredRename(mutationId: string, expectedRevision: string): (() => void) | null {
    if (
      this.disposed ||
      this.renameHold !== null ||
      this.externalUpdateHolds.size > 0 ||
      (this.snapshot.attention !== null && this.snapshot.attentionMutationId !== mutationId) ||
      this.snapshot.baselineRevision !== expectedRevision ||
      this.writeOperation !== null ||
      (this.ambiguousIntent !== null && this.ambiguousIntent === this.mayHaveLanded) ||
      this.readOperation !== null ||
      this.readRequest !== null
    )
      return null;
    this.clearRetry();
    // Saves wait for the rename, so any since then was refused: the text goes out after it.
    this.ambiguousIntent = null;
    return this.takeRenameHold();
  }

  private takeRenameHold(): () => void {
    const hold = {};
    this.renameHold = hold;
    this.clearDebounce();
    this.publish();
    const release = () => {
      if (this.disposed || this.renameHold !== hold) return;
      this.renameHold = null;
      this.renameRelease = null;
      this.publish();
      this.drive();
    };
    this.renameRelease = release;
    return release;
  }

  /** An exact namespace receipt releases its attention, without replacing working input. */
  acknowledgeRecoveredRename(renameRelease: () => void, mutationId: string): boolean {
    if (
      this.disposed ||
      this.renameHold === null ||
      this.renameRelease !== renameRelease ||
      this.snapshot.publicationIntent !== null ||
      (this.snapshot.attentionMutationId !== null &&
        this.snapshot.attentionMutationId !== mutationId)
    )
      return false;
    this.verificationNeeded = false;
    this.missingCreationHold = false;
    this.reconciliationDeferred = false;
    this.update({
      attention: null,
      error: null,
      publicationAttention: null,
      publicationOutcome: null,
      attentionMutationId: null,
      currentMissing: false,
    });
    return true;
  }

  /**
   * The file was renamed while held: saves and reads go to the new path from
   * now on. Only the current rename's holder may do this, and only while held.
   */
  replaceIo(renameRelease: () => void, io: DocumentPersistenceIo<R>): boolean {
    if (this.disposed || this.renameHold === null || this.renameRelease !== renameRelease)
      return false;
    this.io = { ...io };
    // A save sent to the old path can't land at the new one.
    this.mayHaveLanded = null;
    return true;
  }

  /**
   * Pending only because a rename holds the document: nothing unsaved, no
   * deferred reconciliation, no other hold. Recovery copies have nothing to keep.
   */
  pendingOnlyForRename(): boolean {
    return (
      this.renameHold !== null &&
      this.snapshot.draftSource === this.snapshot.baselineSource &&
      !this.snapshot.currentMissing &&
      this.snapshot.conflict === null &&
      this.snapshot.attention === null &&
      this.writeOperation === null &&
      this.ambiguousIntent === null &&
      !this.reconciliationDeferred &&
      this.externalUpdateHolds.size === 0
    );
  }

  setConnected(connected: boolean): void {
    if (this.disposed || connected === this.connected) return;
    this.connected = connected;
    if (connected) {
      this.requestedGeneration += 1;
      this.saveFailures = 0;
      this.readFailures = 0;
      this.clearRetry();
      if (
        this.snapshot.attention === null &&
        this.snapshot.error !== null &&
        this.stopped === null &&
        this.classify(this.snapshot.error) === "disconnected"
      ) {
        this.update({ error: null });
      }
      this.drive();
    }
    this.publish();
  }

  /** The registry may evict only clean, idle entries; releasing a view does not call this. */
  dispose(): boolean {
    if (
      this.snapshot.pending ||
      this.readOperation !== null ||
      this.readRequest !== null ||
      this.snapshot.conflict !== null ||
      this.snapshot.error !== null
    ) {
      return false;
    }
    return this.retireClean();
  }

  /** Only after a successful rename: retire the old identity without applying a late read. */
  retireClean(): boolean {
    if (
      this.snapshot.draftSource !== this.snapshot.baselineSource ||
      this.externalUpdateHolds.size > 0 ||
      this.writeOperation !== null ||
      this.ambiguousIntent !== null ||
      this.snapshot.conflict !== null ||
      this.snapshot.attention !== null ||
      this.snapshot.error !== null
    )
      return false;
    this.disposed = true;
    this.renameHold = null;
    this.renameRelease = null;
    this.readOperation?.request.resolve?.(false);
    this.readRequest?.resolve?.(false);
    this.readOperation = null;
    this.readRequest = null;
    this.clearDebounce();
    this.clearRetry();
    if (this.keepLocalRetry !== null) clearTimeout(this.keepLocalRetry);
    this.keepLocalRetry = null;
    for (const resolve of this.waiters) resolve(false);
    this.waiters.clear();
    this.listeners.clear();
    this.changeListeners.clear();
    this.announcing.length = 0;
    this.history.clear();
    this.changeLog = [];
    this.changeLogChars = 0;
    this.draftText = null;
    return true;
  }

  /** Returns the change this update recorded, if it moved the version. */
  private update(
    patch: Partial<DocumentPersistenceSnapshot>,
    defer = false,
  ): DocumentSourceChange | null {
    const previous = this.snapshot;
    this.snapshot = { ...this.snapshot, ...patch };
    if (this.snapshot.draftSource === this.snapshot.baselineSource) this.replacesOther = false;
    if (this.restored !== null && this.snapshot.baselineSource !== previous.baselineSource)
      this.restored =
        previous.draftSource === this.restored.source
          ? { ...this.restored, source: this.snapshot.draftSource }
          : null;
    let change: DocumentSourceChange | null = null;
    if (!this.tracking) this.nextChange = null;
    else {
      if (this.snapshot.editVersion !== previous.editVersion) change = this.recordVersion(previous);
      else this.nextChange = null;
      if (this.snapshot.baselineSource !== previous.baselineSource) {
        this.baselineVersion = this.confirmedBaselineVersion ?? null;
      }
      this.confirmedBaselineVersion = undefined;
      if (this.snapshot.baselineSource === this.snapshot.draftSource)
        this.baselineVersion = this.snapshot.editVersion;
    }
    this.publish(defer);
    return change;
  }

  /**
   * Log the version step from `previous`. A step this owner did not make as a
   * local edit (an adopted or merged outside change) moves the undo history
   * over it instead of becoming a step.
   */
  private recordVersion(previous: DocumentPersistenceSnapshot): DocumentSourceChange {
    const planned = this.nextChange;
    this.nextChange = null;
    const before = previous.draftSource;
    const after = this.snapshot.draftSource;
    let patches = planned?.patches ?? null;
    if (patches !== null && planned?.kind === "external") {
      // A format's merge patches are trusted only when they reproduce its source.
      try {
        if (applyExactSourcePatches(before, patches) !== after) patches = null;
      } catch {
        patches = null;
      }
    }
    patches ??= before === after ? [] : diffSourceLines(before, after);
    const kind = planned?.kind ?? "external";
    if (kind === "external") this.history.rebase(patches);
    const change: DocumentSourceChange = {
      fromVersion: previous.editVersion,
      toVersion: this.snapshot.editVersion,
      patches,
      origin: planned?.origin ?? "external",
      kind,
    };
    this.changeLog.push(change);
    for (const patch of patches)
      this.changeLogChars += patch.removed.length + patch.replacement.length;
    const maxEntries = this.options.changeLog?.maxEntries ?? 1_024;
    const maxChars = this.options.changeLog?.maxChars ?? 4_000_000;
    while (
      this.changeLog.length > 1 &&
      (this.changeLog.length > maxEntries || this.changeLogChars > maxChars)
    ) {
      for (const patch of this.changeLog.shift()!.patches)
        this.changeLogChars -= patch.removed.length + patch.replacement.length;
    }
    this.announcing.push(change);
    return change;
  }

  /** The version the save that just landed replaced, offered back to the person. */
  private offerReplaced(): Partial<DocumentPersistenceSnapshot> {
    if (!this.replacesOther) return {};
    this.replacesOther = false;
    return { recoverySource: this.snapshot.baselineSource, recoveryFromElsewhere: true };
  }

  private publish(defer = false): void {
    const needsPublication =
      this.snapshot.draftSource !== this.snapshot.baselineSource ||
      this.snapshot.conflict !== null ||
      this.writeOperation !== null ||
      this.ambiguousIntent !== null ||
      this.snapshot.currentMissing ||
      this.snapshot.attention !== null ||
      this.snapshot.authorizedCurrentReview !== null;
    if (!needsPublication) {
      this.saveFailures = 0;
      if (this.saveDue || this.stopped !== null) this.snapshot = { ...this.snapshot, error: null };
    }
    // An ordinary save may already be keeping the local text; it isn't a stopping flush's to end.
    if (this.conflictStops > 0 && this.snapshot.conflict !== null && !this.keepingLocal)
      this.stopped ??= { error: null };
    // Attention holds every save by itself, until the person's review sends the text on.
    if (!needsPublication || this.snapshot.attention !== null) this.stopped = null;
    if (
      !needsPublication ||
      this.snapshot.conflict !== null ||
      this.snapshot.attention !== null ||
      this.stopped !== null
    )
      this.saveDue = false;
    const pending =
      needsPublication ||
      this.renameHold !== null ||
      this.reconciliationDeferred ||
      this.externalUpdateHolds.size > 0;
    if (!pending) this.endWait();
    this.snapshot = {
      ...this.snapshot,
      pending,
      publicationSource: this.writeOperation?.intent.source ?? this.ambiguousIntent?.source ?? null,
      publicationIntent: this.writeOperation?.intent ?? this.ambiguousIntent,
      editingBlocked: this.renameHold !== null,
      inFlight: this.writeOperation !== null,
      reading: this.readOperation !== null || this.readRequest !== null,
      savePaused: this.stopped !== null,
      retrying:
        this.snapshot.attention === null &&
        (this.retryTimer !== null || (!this.connected && needsPublication && !this.stopped)),
      transitionVersion: this.snapshot.transitionVersion + 1,
      canUndo: this.history.canUndo,
      canRedo: this.history.canRedo,
      error:
        !this.connected &&
        needsPublication &&
        this.snapshot.error === null &&
        this.snapshot.conflict === null
          ? this.disconnectedError
          : !needsPublication && this.snapshot.error === this.disconnectedError
            ? null
            : // A read says nothing about the save that stopped, unless it leads to a question.
              (this.snapshot.error ??
              (this.snapshot.restoredDraft ? null : this.stopped?.error) ??
              null),
    };
    if (!defer) this.notifyObservers();
  }

  private notifyObservers() {
    this.announceChanges();
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        console.error("Document persistence observer failed:", error);
      }
    }
    this.keepLocalOverConflict();
    this.settleWaiters();
  }

  /**
   * Every change listener hears every change once, in version order. A change
   * made by a listener is queued and announced after the current one reaches
   * all listeners, never nested inside it.
   */
  private announceChanges(): void {
    if (this.announcingNow) return;
    this.announcingNow = true;
    try {
      for (let change = this.announcing.shift(); change; change = this.announcing.shift()) {
        // A listener added during delivery starts from the snapshot, which already holds this change.
        for (const listener of Array.from(this.changeListeners)) {
          if (this.disposed || !this.changeListeners.has(listener)) continue;
          try {
            listener(change);
          } catch (error) {
            console.error("Document change observer failed:", error);
          }
        }
      }
    } finally {
      this.announcingNow = false;
    }
  }

  private settleWaiters(): void {
    const blocked =
      this.snapshot.attention !== null || this.conflictWaits || this.snapshot.error !== null;
    if (
      !blocked &&
      (this.snapshot.pending || this.readOperation !== null || this.readRequest !== null)
    ) {
      return;
    }
    for (const resolve of this.waiters) resolve(!blocked);
    this.waiters.clear();
  }

  private scheduleDraft(): void {
    if (!this.snapshot.pending) {
      this.dirtySince = null;
      this.clearDebounce();
      this.drive();
      return;
    }
    if (this.dirtySince === null) this.dirtySince = Date.now();
    if (
      this.writeOperation !== null ||
      this.externalUpdateHolds.size > 0 ||
      this.readOperation !== null ||
      (this.snapshot.error !== null && !this.saveDue) ||
      this.snapshot.attention !== null ||
      this.snapshot.conflict !== null ||
      this.missingCreationHold ||
      this.retryTimer !== null
    ) {
      return;
    }
    this.clearDebounce();
    if (this.waiters.size > 0) {
      this.drive();
      return;
    }
    const delay = Math.max(
      0,
      Math.min(
        this.options.debounceMs ?? 500,
        this.dirtySince + (this.options.maxWaitMs ?? 2_000) - Date.now(),
      ),
    );
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.drive();
    }, delay);
  }

  private drive(): void {
    if (
      this.disposed ||
      this.externalUpdateHolds.size > 0 ||
      this.renameHold !== null ||
      this.reconciliationDeferred ||
      !this.connected ||
      this.writeOperation !== null ||
      this.readOperation !== null ||
      this.retryTimer !== null
    ) {
      return;
    }
    if (this.snapshot.attention !== null && this.readRequest?.purpose.type !== "retained") return;
    if (this.readRequest !== null) {
      const request = this.readRequest;
      this.readRequest = null;
      this.startRead(request);
      return;
    }
    if (this.snapshot.conflict !== null || (this.snapshot.error !== null && !this.saveDue)) return;
    if (this.missingCreationHold) return;
    if (this.verificationNeeded || this.restored?.lost) {
      this.startRead({ purpose: { type: "verify" } });
      return;
    }
    if (this.debounceTimer !== null || this.stopped !== null) return;
    if (this.ambiguousIntent !== null) {
      // A failed save never goes out over newer typing or an undo: see what landed first.
      if (!this.publicationUncertain && this.ambiguousIntent.source !== this.snapshot.draftSource)
        this.startRead({ purpose: { type: "verify" } });
      else this.startWrite(this.ambiguousIntent);
    } else if (
      this.snapshot.currentMissing ||
      this.snapshot.draftSource !== this.snapshot.baselineSource
    ) {
      const intent = beginDocumentSave(this.snapshot)!;
      this.issuedIntents.add(intent);
      this.startWrite(intent);
    } else if (this.requestedGeneration > this.reconciledGeneration) {
      this.startRead({ purpose: { type: "freshness" } });
    } else {
      this.dirtySince = null;
      this.settleWaiters();
    }
  }

  private startWrite(intent: DocumentSaveIntent): void {
    const id = this.nextOperationId++;
    this.saveDue = false;
    this.writeOperation = { id, intent };
    this.ambiguousIntent = intent;
    this.publish();
    void this.performWrite(id, intent);
  }

  private async performWrite(id: number, intent: DocumentSaveIntent): Promise<void> {
    try {
      const result = await this.io.write(intent);
      if (this.writeOperation?.id !== id) return;
      this.writeOperation = null;
      this.ambiguousIntent = null;
      this.publicationUncertain = false;
      this.mayHaveLanded = null;
      this.endWait();
      this.reconciliationCount = 0;
      this.saveFailures = 0;
      this.confirmedBaselineVersion = this.issuedIntents.has(intent) ? intent.editVersion : null;
      this.update({
        ...this.offerReplaced(),
        baselineSource: intent.source,
        baselineRevision: result.revision,
        confirmedEditVersion: Math.max(this.snapshot.confirmedEditVersion, intent.editVersion),
        error: null,
        currentMissing: false,
      });
      this.scheduleDraft();
    } catch (error) {
      if (this.writeOperation?.id !== id) return;
      this.writeOperation = null;
      this.saveDue = true;
      const kind = this.classify(error);
      if (kind === "rolled_back") {
        // A compensated save consumed its receipts. Re-read before issuing
        // fresh intents and back off if a companion repeatedly fails.
        this.publicationUncertain = false;
        this.verificationNeeded = true;
        this.handleFailure(error, "transient");
      } else if (kind === "conflict" || this.restored?.lost) {
        this.publicationUncertain = false;
        this.verificationNeeded = true;
        this.update({ error: null });
        this.drive();
      } else {
        if (this.io.describeOutcome?.(error) !== "unchanged") this.mayHaveLanded = intent;
        this.handleFailure(error, kind);
      }
    }
  }

  private requestRead(purpose: ReadPurpose): Promise<boolean> {
    if (this.readRequest !== null || this.readOperation?.request.resolve !== undefined) {
      // A manual refresh may have cleared a backoff timer. Keep the already
      // requested resolution progressing instead of replacing or stranding it.
      this.drive();
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      this.readRequest = { purpose, resolve };
      this.drive();
      if (this.readRequest !== null) this.publish();
    });
  }

  private startRead(request: ReadRequest): void {
    const operation: ActiveRead = {
      id: this.nextOperationId++,
      request,
      generation: this.requestedGeneration,
      editVersion: this.snapshot.editVersion,
      externalUpdatesGeneration: this.externalUpdatesGeneration,
    };
    this.readOperation = operation;
    this.publish();
    void this.performRead(operation);
  }

  private async performRead(operation: ActiveRead): Promise<void> {
    try {
      if (operation.request.purpose.type === "retained") {
        await this.performRetainedRead(operation);
        return;
      }
      const disk = await this.io.read();
      if (this.readOperation?.id !== operation.id) return;
      const purpose = operation.request.purpose;
      // Keep the read active while handing over late keystrokes. The callback
      // can change the draft and notify subscribers before we accept the read.
      const refused =
        purpose.type === "local" &&
        disk.revision === purpose.expectedRevision &&
        !disk.readOnly &&
        !disk.truncated &&
        !disk.publicationAttention &&
        purpose.prepareDraft?.() === false;
      if (this.readOperation?.id !== operation.id) return;
      this.readOperation = null;
      if (
        this.externalUpdateHolds.size > 0 ||
        operation.externalUpdatesGeneration !== this.externalUpdatesGeneration
      ) {
        this.deferHeldRead(operation);
        return;
      }
      if (
        refused ||
        (purpose.type === "freshness" && operation.editVersion !== this.snapshot.editVersion) ||
        (purpose.type === "disk" && purpose.editVersion !== this.snapshot.editVersion)
      ) {
        // A disk choice protects edits made after the click, including while
        // transient retries or newer watcher generations delayed that choice.
        operation.request.resolve?.(false);
        this.publish();
        this.scheduleDraft();
        return;
      }
      if (operation.generation !== this.requestedGeneration) {
        // A later event may describe bytes not represented by this read.
        this.readRequest ??= operation.request;
        if (this.readRequest !== operation.request) operation.request.resolve?.(false);
        this.publish();
        this.drive();
        return;
      }
      if (disk.truncated || disk.readOnly) {
        operation.request.resolve?.(false);
        this.handleReadFailure(
          new Error(
            disk.truncated
              ? "The file is too large to read completely; your local edits remain open."
              : "The file is now read-only; your local edits remain open.",
          ),
          "terminal",
        );
        return;
      }
      this.reconciledGeneration = operation.generation;
      this.readFailures = 0;
      const accepted = this.acceptRead(disk, purpose);
      operation.request.resolve?.(accepted);
      this.scheduleDraft();
    } catch (error) {
      if (this.readOperation?.id !== operation.id) return;
      this.readOperation = null;
      if (
        this.externalUpdateHolds.size > 0 ||
        operation.externalUpdatesGeneration !== this.externalUpdatesGeneration
      ) {
        this.deferHeldRead(operation);
        return;
      }
      if (operation.request.purpose.type === "retained") {
        operation.request.resolve?.(false);
        this.publish();
        return;
      }
      const kind = this.classify(error);
      // Text typed since the last save is due too, though no save of it was tried yet.
      const { draftSource, baselineSource, conflict, attention } = this.snapshot;
      if (
        kind === "transient" &&
        operation.request.purpose.type !== "disk" &&
        draftSource !== baselineSource &&
        conflict === null &&
        attention === null &&
        this.stopped === null
      )
        this.saveDue = true;
      const delays = this.options.retryDelaysMs ?? [250, 1_000, 3_000];
      // The check before a save goes again is one of that save's tries.
      const failures = this.saveDue ? this.saveFailures : this.readFailures;
      const delay = delays[failures];
      if (kind === "transient" && delay !== undefined) {
        this.readRequest ??= operation.request;
        this.clearDebounce();
        if (this.saveDue) this.saveFailures += 1;
        else this.readFailures += 1;
        this.retryAfter(delay);
        this.publish();
      } else {
        operation.request.resolve?.(false);
        if (
          operation.request.purpose.type === "freshness" &&
          !this.snapshot.pending &&
          (kind === "transient" || kind === "disconnected")
        ) {
          // A failed background refresh is not an unsaved edit. Leave its
          // generation unreconciled so the next hint/reconnect reads again.
          if (kind === "disconnected") this.connected = false;
          this.readFailures = 0;
          this.update({ error: null });
        } else {
          this.readFailure = error;
          this.handleReadFailure(error, kind);
        }
      }
    }
  }

  private async performRetainedRead(operation: ActiveRead): Promise<void> {
    const purpose = operation.request.purpose;
    if (purpose.type !== "retained") return;
    let initialAttention = this.snapshot.publicationAttention;
    const isCurrent = () =>
      !this.disposed &&
      this.connected &&
      this.readOperation?.id === operation.id &&
      this.externalUpdateHolds.size === 0 &&
      operation.externalUpdatesGeneration === this.externalUpdatesGeneration &&
      operation.generation === this.requestedGeneration &&
      this.snapshot.attention !== null &&
      this.snapshot.publicationAttention === initialAttention &&
      (initialAttention === null || initialAttention.recoveryId === purpose.recoveryId);
    const reject = (attention?: DocumentFilePublicationAttention | null) => {
      this.readOperation = null;
      operation.request.resolve?.(false);
      if (attention) this.observePublicationAttention(attention);
      else this.publish();
    };
    const persist = this.io.persistAuthorizedCurrentReview;
    if (!isCurrent() || persist === undefined) {
      reject();
      return;
    }
    let authorized = this.snapshot.authorizedCurrentReview;
    if (authorized === null) {
      const disk = await (this.io.readForReview?.() ?? this.io.read());
      const attention = disk.publicationAttention ?? initialAttention;
      if (
        !isCurrent() ||
        purpose.editVersion !== this.snapshot.editVersion ||
        disk.readOnly ||
        disk.truncated ||
        disk.revision !== purpose.currentRevision ||
        (purpose.currentRevision === null ? disk.missing !== true : disk.missing === true) ||
        attention?.recoveryId !== purpose.recoveryId ||
        this.io.resolve === undefined
      ) {
        reject(
          disk.publicationAttention?.recoveryId === purpose.recoveryId
            ? null
            : disk.publicationAttention,
        );
        return;
      }
      if (initialAttention === null && attention !== null) {
        initialAttention = attention;
        this.update({
          publicationAttention: attention,
          attention: "recovery_required",
          publicationOutcome: "retained-attention",
          attentionMutationId: attention.mutationId,
        });
      }
      const resolved = await this.io.resolve({
        recoveryId: purpose.recoveryId,
        currentRevision: purpose.currentRevision,
      });
      if (
        this.snapshot.publicationAttention !== initialAttention ||
        this.snapshot.attention === null ||
        resolved.revision !== purpose.currentRevision
      ) {
        reject();
        return;
      }
      authorized = { recoveryId: purpose.recoveryId, currentRevision: purpose.currentRevision };
      this.update({ authorizedCurrentReview: authorized });
    }
    if (
      authorized.recoveryId !== purpose.recoveryId ||
      authorized.currentRevision !== purpose.currentRevision
    ) {
      reject();
      return;
    }
    // Restored and failed admissions must re-prove journal ownership, but never
    // issue a second native resolution for the already authorized revision.
    await persist(this.snapshot);
    if (!isCurrent() || this.snapshot.authorizedCurrentReview !== authorized) {
      reject();
      return;
    }
    const verified = await (this.io.readForReview?.() ?? this.io.read());
    if (
      !isCurrent() ||
      verified.readOnly ||
      verified.truncated ||
      verified.publicationAttention != null ||
      verified.revision !== authorized.currentRevision ||
      (authorized.currentRevision === null ? verified.missing !== true : verified.missing === true)
    ) {
      reject(verified.publicationAttention);
      return;
    }
    let accepted: DocumentPersistenceSnapshot;
    do {
      const current = this.snapshot;
      accepted = {
        ...current,
        ...(verified.missing
          ? { currentMissing: true, conflict: null }
          : {
              currentMissing: false,
              baselineSource: verified.source,
              baselineRevision: verified.revision,
              conflict:
                verified.source === current.draftSource
                  ? null
                  : { externalSource: verified.source, externalRevision: verified.revision },
            }),
        authorizedCurrentReview: null,
        publicationSource: null,
        publicationIntent: null,
        attention: null,
        publicationAttention: null,
        publicationOutcome: null,
        attentionMutationId: null,
        error: null,
        pending: verified.missing === true || verified.source !== current.draftSource,
      };
      // Clear the phase and attention in the same strict journal transaction.
      // Typing during that transaction must also be durable before settlement.
      await persist(accepted);
      if (!isCurrent() || this.snapshot.authorizedCurrentReview !== authorized) {
        await persist(this.snapshot);
        reject();
        return;
      }
    } while (accepted.editVersion !== this.snapshot.editVersion);
    this.readOperation = null;
    this.ambiguousIntent = null;
    this.verificationNeeded = false;
    this.publicationUncertain = false;
    this.reconciledGeneration = operation.generation;
    this.missingCreationHold = verified.missing === true;
    this.update(accepted);
    operation.request.resolve?.(true);
  }

  private deferHeldRead(operation: ActiveRead): void {
    if (this.snapshot.attention !== null) {
      operation.request.resolve?.(false);
      this.publish();
      return;
    }
    this.verificationNeeded = true;
    this.readRequest ??= operation.request;
    if (this.readRequest !== operation.request) operation.request.resolve?.(false);
    this.publish();
    this.drive();
  }

  private acceptRead(disk: DocumentPersistenceReadResult, purpose: ReadPurpose): boolean {
    const current = this.snapshot;
    if (disk.publicationAttention) {
      this.observePublicationAttention(disk.publicationAttention);
      return false;
    }
    if (current.attention !== null) return false;
    if (current.conflict !== null && purpose.type === "verify") {
      this.update({
        conflict: { externalSource: disk.source, externalRevision: disk.revision },
        error: null,
      });
      return false;
    }
    if (
      (purpose.type === "local" || purpose.type === "disk") &&
      purpose.expectedRevision !== undefined &&
      disk.revision !== purpose.expectedRevision
    ) {
      this.ambiguousIntent = null;
      this.verificationNeeded = false;
      this.missingCreationHold = false;
      this.update({
        conflict: { externalSource: disk.source, externalRevision: disk.revision },
        currentMissing: false,
        error: null,
      });
      return false;
    }
    // Keep includes later local edits. Use disk must never replace newer input.
    if (
      (purpose.type === "disk" || purpose.type === "local") &&
      this.options.holdsUnpublishedInput?.()
    ) {
      this.publish();
      return false;
    }
    if (purpose.type === "disk") {
      this.ambiguousIntent = null;
      this.verificationNeeded = false;
      this.missingCreationHold = false;
      this.update({
        recoverySource: current.draftSource,
        recoveryFromElsewhere: false,
        baselineSource: disk.source,
        baselineRevision: disk.revision,
        currentMissing: false,
        draftSource: disk.source,
        editVersion: current.editVersion + 1,
        confirmedEditVersion: current.editVersion + 1,
        conflict: null,
        restoredDraft: false,
        error: null,
      });
      return true;
    }
    if (purpose.type === "local") {
      this.ambiguousIntent = null;
      this.verificationNeeded = false;
      this.missingCreationHold = false;
      this.update({
        baselineSource: disk.source,
        baselineRevision: disk.revision,
        currentMissing: false,
        conflict: null,
        restoredDraft: false,
        error: null,
      });
      return true;
    }
    const attempted = this.ambiguousIntent;
    if (this.publicationUncertain && attempted !== null) {
      // A read cannot identify the object published by an ambiguous operation.
      // Rejoin its durable receipt before acknowledging or creating a new intent.
      this.verificationNeeded = false;
      this.update({ error: null });
      return false;
    }
    if (current.currentMissing) {
      this.missingCreationHold = false;
      this.verificationNeeded = false;
      this.update({
        currentMissing: false,
        baselineSource: disk.source,
        baselineRevision: disk.revision,
        error: null,
        conflict:
          disk.source === current.draftSource
            ? null
            : { externalSource: disk.source, externalRevision: disk.revision },
      });
      return disk.source === current.draftSource;
    }
    const matchesDraft = disk.source === current.draftSource;
    if (
      this.options.reviewsReplayedSave &&
      attempted !== null &&
      attempted === this.options.initialPublication &&
      !matchesDraft
    ) {
      this.ambiguousIntent = null;
      this.verificationNeeded = false;
      this.update({
        conflict: { externalSource: disk.source, externalRevision: disk.revision },
        error: null,
      });
      return false;
    }
    // A refused save wrote nothing: the same text on disk is someone else's, and an undo of it
    // leaves nothing unsaved, unless an earlier save may have landed.
    const refused = attempted !== null && attempted !== this.mayHaveLanded;
    const matchesAttempt = attempted !== null && !refused && disk.source === attempted.source;
    const yielded = this.restored?.lost ? this.restored.source : null;
    const baselineSource = yielded ?? current.baselineSource;
    const matchesBaseline = disk.source === baselineSource;
    const clean =
      !current.pending ||
      yielded === current.draftSource ||
      (refused && this.mayHaveLanded === null && current.draftSource === current.baselineSource);
    if (matchesAttempt) {
      this.saveDue = false;
      this.saveFailures = 0;
    }
    // A save still due shows its failure until it lands. A read that worked ends a read's own.
    const failing = this.saveDue && current.error !== this.readFailure ? current.error : null;
    // Text the person has since moved on from may or may not be on disk, so a merge can't
    // tell their undo from someone else's change.
    const canReconcile =
      !this.publicationUncertain &&
      this.reconciliationCount < 3 &&
      !(this.mayHaveLanded !== null && attempted?.source !== current.draftSource);
    const settle = () => {
      this.ambiguousIntent = null;
      this.verificationNeeded = false;
      if (yielded !== null) this.restored = null;
    };
    if (matchesDraft || matchesAttempt || matchesBaseline) {
      settle();
      this.publicationUncertain = false;
      const adopt = matchesDraft || clean;
      if (!adopt && matchesAttempt && !matchesBaseline)
        this.confirmedBaselineVersion =
          attempted !== null && this.issuedIntents.has(attempted) ? attempted.editVersion : null;
      this.update({
        ...(matchesBaseline ? {} : this.offerReplaced()),
        baselineSource: disk.source,
        baselineRevision: disk.revision,
        ...(adopt ? { draftSource: disk.source } : {}),
        ...(adopt && disk.source !== current.draftSource
          ? { editVersion: current.editVersion + 1 }
          : {}),
        confirmedEditVersion: adopt
          ? current.editVersion + (disk.source !== current.draftSource ? 1 : 0)
          : matchesAttempt
            ? Math.max(current.confirmedEditVersion, attempted.editVersion)
            : current.confirmedEditVersion,
        conflict: null,
        error: failing,
      });
      return true;
    }
    if (canReconcile) {
      const merged = this.reconcile(baselineSource, current.draftSource, disk.source);
      const mergedPatches =
        merged !== null && "patches" in merged && Array.isArray(merged.patches)
          ? (merged.patches as readonly DocumentSourcePatch[])
          : null;
      if (this.externalUpdateHolds.size > 0) {
        this.verificationNeeded = true;
        return false;
      }
      if (merged !== null) {
        const update: DocumentExternalUpdate<R> = {
          ...merged,
          previousSource: current.draftSource,
          editVersion: current.editVersion + 1,
        };
        try {
          const prepared = this.options.prepareExternalUpdate?.(update);
          if (
            this.externalUpdateHolds.size > 0 ||
            this.snapshot.editVersion !== current.editVersion
          ) {
            this.verificationNeeded = true;
            return false;
          }
          if (prepared === "defer") {
            if (this.options.holdsUnpublishedInput?.()) this.readBehindInput = disk;
            this.reconciliationDeferred = true;
            this.verificationNeeded = true;
            this.publish();
            return false;
          }
          if (prepared !== null) {
            prepared?.();
            if (
              this.externalUpdateHolds.size > 0 ||
              this.snapshot.editVersion !== current.editVersion
            ) {
              this.verificationNeeded = true;
              return false;
            }
            this.reconciliationCount = clean ? 0 : this.reconciliationCount + 1;
            this.publicationUncertain = false;
            let exact: readonly ExactSourcePatch[] | null = null;
            try {
              exact =
                mergedPatches === null || !this.tracking
                  ? null
                  : exactSourcePatches(current.draftSource, mergedPatches);
            } catch {
              exact = null;
            }
            settle();
            this.nextChange = { patches: exact, origin: "external", kind: "external" };
            this.update({
              // If the merge needs no write, or the read found our earlier unanswered
              // save, offer the displaced version now. A later save would otherwise
              // offer our own text after the baseline moves to it.
              ...(merged.source === disk.source || disk.source === this.mayHaveLanded?.source
                ? this.offerReplaced()
                : {}),
              baselineSource: disk.source,
              baselineRevision: disk.revision,
              draftSource: merged.source,
              editVersion: update.editVersion,
              ...(clean ? { confirmedEditVersion: update.editVersion } : {}),
              conflict: null,
              error: failing,
            });
            return true;
          }
        } catch {
          // Retain both originals if a view cannot apply the prepared update.
        }
      }
    }
    if (this.externalUpdateHolds.size > 0) {
      this.verificationNeeded = true;
      return false;
    }
    if (clean && this.options.holdsUnpublishedInput?.()) {
      this.readBehindInput = disk;
      this.reconciliationDeferred = true;
      this.verificationNeeded = true;
      this.publish();
      return false;
    }
    settle();
    if (clean) {
      // Preserve the established clean-refresh behavior when an incremental
      // projection is unavailable. No unpublished local content is discarded.
      this.publicationUncertain = false;
      this.reconciliationCount = 0;
      this.update({
        baselineSource: disk.source,
        baselineRevision: disk.revision,
        draftSource: disk.source,
        editVersion: current.editVersion + 1,
        confirmedEditVersion: current.editVersion + 1,
        conflict: null,
        error: null,
      });
      return true;
    }
    this.update({
      conflict: { externalSource: disk.source, externalRevision: disk.revision },
      error: null,
    });
    return false;
  }

  /** A strategy defect keeps the explicit conflict choices instead of failing the read. */
  private reconcile(baselineSource: string, draftSource: string, diskSource: string): R | null {
    // Pinned to the versions merged now, even if the strategy reads it later.
    const { baselineVersion } = this;
    const draftVersion = this.snapshot.editVersion;
    const localPatches = () =>
      this.localPatches(baselineSource, draftSource, baselineVersion, draftVersion);
    let local: readonly ExactSourcePatch[] | undefined;
    const context: DocumentReconcileContext = {
      get localPatches() {
        local ??= localPatches();
        return local;
      },
    };
    try {
      return this.tracking
        ? this.options.reconcile(baselineSource, draftSource, diskSource, context)
        : this.options.reconcile(baselineSource, draftSource, diskSource);
    } catch (error) {
      console.error("Document reconciliation failed:", error);
      return null;
    }
  }

  private classify(error: unknown): DocumentPersistenceFailureKind {
    if (error === this.disconnectedError) return "disconnected";
    try {
      return this.io.classifyFailure(error);
    } catch {
      return "terminal";
    }
  }

  private handleReadFailure(error: unknown, kind: DocumentPersistenceFailureKind): void {
    // The check before saving again failed: the save still goes on trying.
    if (this.saveDue) {
      this.handleFailure(error, kind);
      return;
    }
    this.clearDebounce();
    if (kind === "disconnected") this.connected = false;
    this.update({ error });
  }

  /**
   * A save either lands or it doesn't yet, so a failed one simply goes again. The server knows
   * bytes already in place, which also settles a save whose answer was lost, and nothing about
   * a failure ever stops the person typing. Only a failure that lasts is shown.
   */
  private handleFailure(error: unknown, kind: DocumentPersistenceFailureKind): void {
    this.clearDebounce();
    if (this.conflictStops > 0) {
      // End preparation now. Keep the same publication intent in case the response
      // was lost, so a later ordinary save can still verify what reached disk.
      if (kind === "disconnected") this.connected = false;
      this.stopped = { error };
      this.update({ error });
      return;
    }
    if (kind === "disconnected") {
      this.connected = false;
      this.update({ error });
      return;
    }
    const delays = this.options.retryDelaysMs ?? SAVE_RETRY_DELAYS_MS;
    const delay = delays[Math.min(this.saveFailures, delays.length - 1)] ?? 0;
    this.saveFailures += 1;
    this.retryAfter(delay);
    if (kind !== "transient" || this.saveFailures > QUIET_SAVE_RETRIES) this.update({ error });
    else this.publish();
  }

  private clearDebounce(): void {
    if (this.debounceTimer !== null) clearTimeout(this.debounceTimer);
    this.debounceTimer = null;
  }

  private retryAfter(delay: number): void {
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.publish();
      this.drive();
    }, delay);
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }
}
