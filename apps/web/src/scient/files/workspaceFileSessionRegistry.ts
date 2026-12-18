import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { msg, type Msg } from "gt-react";
import type { ProjectFilePublicationAttention } from "@t3tools/contracts";
import type {
  DocumentRenameIntent,
  MarkdownDraftCheckpointStore,
} from "~/scient/markdownEditor/persistence/markdownDraftCheckpoint";
import type { MarkdownPersistenceTarget } from "~/scient/markdownEditor/persistence/markdownPersistenceTransport";

import {
  WorkspaceFileSaveCoordinator,
  type FileSaveResolutionAction,
  type WorkspaceFileSaveCoordinatorOptions,
} from "./workspaceFileSaveCoordinator";

type AtomCommandFailure<A, E> = Extract<AtomCommandResult<A, E>, { readonly _tag: "Failure" }>;

export interface WorkspaceFileSessionCallbacks<A, E> {
  readonly onPendingChange?: (pending: boolean) => void;
  readonly onRestoredSource?: (contents: string) => void;
  readonly onRenameIntentChange?: (intent: DocumentRenameIntent | null) => void;
  readonly onConfirmed?: (contents: string, value: A) => void;
  readonly onFailure?: (contents: string, result: AtomCommandFailure<A, E>) => void;
  readonly onResolutionApplied?: (action: FileSaveResolutionAction) => void;
  readonly onAttentionChange?: (attention: ProjectFilePublicationAttention | null) => void;
  readonly onRecoveryFailure?: (error: unknown) => void;
  readonly onReviewRequiredChange?: (required: boolean) => void;
  readonly onCurrentMissingChange?: (missing: boolean) => void;
  readonly onRestoredRefusal?: () => void;
}

interface WorkspaceFileSessionTransport<A, E> {
  readonly canPersist?: () => boolean;
  readonly persist: (
    contents: string,
    expectedRevision: string | undefined,
    mutationId: string,
    createOnly?: boolean,
  ) => Promise<AtomCommandResult<A, E>>;
  readonly revisionFromResult: (value: A) => string;
  readonly classifyFailure?: WorkspaceFileSaveCoordinatorOptions<A, E>["classifyFailure"];
  readonly describeAttention?: WorkspaceFileSaveCoordinatorOptions<A, E>["describeAttention"];
  readonly publicationOutcome?: WorkspaceFileSaveCoordinatorOptions<A, E>["publicationOutcome"];
  readonly readForRecovery?: WorkspaceFileSaveCoordinatorOptions<A, E>["readForRecovery"];
  readonly resolveRecovery?: WorkspaceFileSaveCoordinatorOptions<A, E>["resolveRecovery"];
  /** Shared cache publication that must run once per successful write. */
  readonly onPersisted?: (contents: string, value: A) => boolean | void;
}

export interface WorkspaceFileSessionLeaseOptions<A, E> extends WorkspaceFileSessionTransport<
  A,
  E
> {
  readonly key: string;
  /** The file this session saves; a session without one is never in a folder flush. */
  readonly target?: MarkdownPersistenceTarget;
  readonly debounceMs: number;
  readonly initialRevision: string;
  readonly initialSource: string;
  readonly journalStore: MarkdownDraftCheckpointStore;
  readonly initialAttention?: ProjectFilePublicationAttention;
  readonly callbacks?: WorkspaceFileSessionCallbacks<A, E>;
  /**
   * Calls `onWritable` each time the file's host regains write access. The first lease's
   * subscription lasts as long as the session, including after its last lease is released.
   */
  readonly subscribeWritable?: (onWritable: () => void) => () => void;
}

export interface WorkspaceFileSessionLease {
  readonly change: (contents: string) => void;
  readonly getDraftSource: () => string;
  readonly ready: () => Promise<boolean>;
  readonly beginRename: (
    from: MarkdownPersistenceTarget,
    destination: MarkdownPersistenceTarget,
  ) => Promise<DocumentRenameIntent | null>;
  readonly acknowledgeRename: (
    intent: DocumentRenameIntent,
    acknowledgement: NonNullable<DocumentRenameIntent["acknowledgement"]>,
  ) => Promise<boolean>;
  readonly rejectRename: (intent: DocumentRenameIntent, error: unknown) => Promise<boolean>;
  readonly getRenameIntent: () => DocumentRenameIntent | null;
  readonly isRenameCurrent: (intent: DocumentRenameIntent) => boolean;
  readonly flush: () => Promise<boolean>;
  readonly setSuspended: (suspended: boolean) => void;
  readonly syncConfirmedFileRevision: (revision: string, source: string) => void;
  /** `id` names one choice: a choice is applied at most once, whichever view sends it. */
  readonly discardPending: (revision: string, id: number) => void;
  readonly retryPending: (revision: string, id: number) => void;
  /** **Try again** after a transient failure: sends the retained request again, nothing else. */
  readonly resendPending: (id: number) => void;
  /** A read found the file gone. */
  readonly checkMissing: () => void;
  readonly reconcileMatchingFile: (revision: string) => void;
  readonly observePublicationAttention: (
    attention: ProjectFilePublicationAttention | null | undefined,
  ) => void;
  readonly resolveRetainedAttention: (
    recoveryId: string,
    currentRevision: string | null,
  ) => Promise<boolean>;
  readonly reviewUnchangedRefusal: (currentRevision: string | null) => Promise<boolean>;
  readonly recreateMissingCurrent: (contents?: string) => boolean;
  readonly currentMissing: boolean;
  readonly noteMutationFailure: (error: unknown, mutationId: string) => void;
  readonly publicationAttention: ProjectFilePublicationAttention | null;
  readonly reviewRequired: boolean;
  readonly release: () => void;
}

/**
 * Scient's own `msg()` message, rendered in the reader's language where it is shown. Text a save
 * reports, such as an OS error, stays a plain string and is shown as it is.
 */
export interface TranslatableMessage {
  readonly translate: string | Msg;
}

/** Why a session could not save: the file changed outside it, or the save failed. */
export type WorkspaceFileSessionProblem =
  | { readonly kind: "conflict" }
  | { readonly kind: "save-failed"; readonly message?: string | TranslatableMessage };

export type WorkspaceFileSessionFlushOutcome =
  | { readonly target: MarkdownPersistenceTarget; readonly saved: true }
  | {
      readonly target: MarkdownPersistenceTarget;
      readonly saved: false;
      readonly problem: WorkspaceFileSessionProblem;
    };

interface LeaseRecord<A, E> {
  readonly id: symbol;
  readonly callbacks: WorkspaceFileSessionCallbacks<A, E>;
  readonly transport: WorkspaceFileSessionTransport<A, E>;
  readonly debounceMs: number;
  lastObservedRevision: string;
  active: boolean;
  suspended: boolean;
}

interface SessionEntry<A, E> {
  readonly key: string;
  readonly target: MarkdownPersistenceTarget | undefined;
  coordinator: WorkspaceFileSaveCoordinator<A, E>;
  readonly leases: Map<symbol, LeaseRecord<A, E>>;
  readonly pendingCallbacks: Set<(pending: boolean) => void>;
  fallbackTransport: WorkspaceFileSessionTransport<A, E>;
  persistTransport: WorkspaceFileSessionTransport<A, E> | null;
  pending: boolean;
  lastFailure:
    | { readonly contents: string; readonly result: AtomCommandFailure<A, E> }
    | { readonly error: unknown }
    | null;
  /** A restored refusal waits for a choice; later views are told as well. */
  restoredRefusal: boolean;
  usedResolutionIds: Set<number>;
  generation: number;
  unsubscribeWritable: () => void;
}

function lastLease<A, E>(entry: SessionEntry<A, E>): LeaseRecord<A, E> | null {
  let result: LeaseRecord<A, E> | null = null;
  for (const lease of entry.leases.values()) result = lease;
  return result;
}

function activeTransport<A, E>(entry: SessionEntry<A, E>): WorkspaceFileSessionTransport<A, E> {
  return lastLease(entry)?.transport ?? entry.fallbackTransport;
}

function broadcast<A, E>(
  entry: SessionEntry<A, E>,
  notify: (callbacks: WorkspaceFileSessionCallbacks<A, E>) => void,
): void {
  for (const lease of entry.leases.values()) {
    if (lease.active) notify(lease.callbacks);
  }
}

/**
 * Owns one serial persistence pipeline for every logical workspace file key.
 * React surfaces acquire leases; the last release flushes, but an in-flight
 * session remains reusable until it is clean so remounts cannot race a second
 * writer against it.
 */
export class WorkspaceFileSessionRegistry<A = unknown, E = unknown> {
  private readonly entries = new Map<string, SessionEntry<A, E>>();
  private readonly retiring = new Map<string, Promise<void>>();

  acquire(options: WorkspaceFileSessionLeaseOptions<A, E>): WorkspaceFileSessionLease {
    let entry = this.entries.get(options.key);
    const transport: WorkspaceFileSessionTransport<A, E> = {
      ...(options.canPersist === undefined ? {} : { canPersist: options.canPersist }),
      persist: options.persist,
      revisionFromResult: options.revisionFromResult,
      ...(options.classifyFailure === undefined
        ? {}
        : { classifyFailure: options.classifyFailure }),
      ...(options.describeAttention === undefined
        ? {}
        : { describeAttention: options.describeAttention }),
      ...(options.publicationOutcome === undefined
        ? {}
        : { publicationOutcome: options.publicationOutcome }),
      ...(options.readForRecovery === undefined
        ? {}
        : { readForRecovery: options.readForRecovery }),
      ...(options.resolveRecovery === undefined
        ? {}
        : { resolveRecovery: options.resolveRecovery }),
      ...(options.onPersisted === undefined ? {} : { onPersisted: options.onPersisted }),
    };
    if (entry === undefined) {
      entry = this.createEntry(options, transport);
      this.entries.set(options.key, entry);
    } else {
      entry.generation += 1;
      entry.fallbackTransport = transport;
    }

    const record: LeaseRecord<A, E> = {
      id: Symbol(options.key),
      callbacks: options.callbacks ?? {},
      transport,
      debounceMs: options.debounceMs,
      lastObservedRevision: options.initialRevision,
      active: true,
      suspended: false,
    };
    entry.leases.set(record.id, record);
    if (entry.pending && record.callbacks.onPendingChange !== undefined) {
      const callback = record.callbacks.onPendingChange;
      if (!entry.pendingCallbacks.has(callback)) {
        entry.pendingCallbacks.add(callback);
        callback(true);
      }
    }
    if (entry.lastFailure !== null) {
      if ("result" in entry.lastFailure) {
        record.callbacks.onFailure?.(entry.lastFailure.contents, entry.lastFailure.result);
      } else record.callbacks.onRecoveryFailure?.(entry.lastFailure.error);
    }
    if (entry.restoredRefusal) record.callbacks.onRestoredRefusal?.();
    if (entry.coordinator.publicationAttention !== null) {
      record.callbacks.onAttentionChange?.(entry.coordinator.publicationAttention);
    }
    record.callbacks.onReviewRequiredChange?.(entry.coordinator.reviewRequired);
    record.callbacks.onCurrentMissingChange?.(entry.coordinator.currentMissing);

    const currentEntry = entry;
    const ifActive = (action: () => void): void => {
      if (record.active) action();
    };
    return {
      get publicationAttention() {
        return currentEntry.coordinator.publicationAttention;
      },
      getRenameIntent: () => currentEntry.coordinator.getRenameIntent(),
      getDraftSource: () => currentEntry.coordinator.getDraftSource(),
      isRenameCurrent: (intent) =>
        record.active && currentEntry.coordinator.isRenameCurrent(intent),
      beginRename: async (from, destination) => {
        if (!record.active) return null;
        const intent = await currentEntry.coordinator.beginRename(from, destination);
        return record.active ? intent : null;
      },
      acknowledgeRename: async (intent, acknowledgement) => {
        if (!record.active) return false;
        const settled = await currentEntry.coordinator.acknowledgeRename(intent, acknowledgement);
        if (settled && this.entries.get(currentEntry.key) === currentEntry) {
          this.entries.delete(currentEntry.key);
          currentEntry.unsubscribeWritable();
          currentEntry.pending = false;
          for (const callback of currentEntry.pendingCallbacks) callback(false);
          currentEntry.pendingCallbacks.clear();
        }
        return settled && record.active;
      },
      rejectRename: (intent, error) =>
        record.active
          ? currentEntry.coordinator.rejectRename(intent, error)
          : Promise.resolve(false),
      ready: () => (record.active ? currentEntry.coordinator.ready() : Promise.resolve(false)),
      get reviewRequired() {
        return currentEntry.coordinator.reviewRequired;
      },
      get currentMissing() {
        return currentEntry.coordinator.currentMissing;
      },
      recreateMissingCurrent: (contents) =>
        record.active && currentEntry.coordinator.recreateMissingCurrent(contents),
      flush: () => (record.active ? currentEntry.coordinator.flush() : Promise.resolve(false)),
      change: (contents) =>
        ifActive(() => {
          currentEntry.coordinator.change(contents, record.debounceMs);
        }),
      setSuspended: (suspended) =>
        ifActive(() => {
          if (record.suspended === suspended) return;
          record.suspended = suspended;
          currentEntry.coordinator.setSuspended(
            [...currentEntry.leases.values()].some((lease) => lease.active && lease.suspended),
          );
        }),
      reconcileMatchingFile: (revision) =>
        ifActive(() => {
          void currentEntry.coordinator.reconcileMatchingFile(revision);
        }),
      syncConfirmedFileRevision: (revision, source) =>
        ifActive(() => {
          // Acquiring a second view must not let its possibly stale initial
          // render regress the revision already owned by the shared session.
          // Only a revision change observed after this lease joined is new
          // evidence from the authoritative file query.
          if (record.lastObservedRevision === revision) return;
          record.lastObservedRevision = revision;
          currentEntry.coordinator.syncConfirmedFileRevision(revision, source);
        }),
      discardPending: (revision, id) =>
        ifActive(() => this.resolve(currentEntry, "discard", revision, id)),
      retryPending: (revision, id) =>
        ifActive(() => this.resolve(currentEntry, "retry", revision, id)),
      resendPending: (id) =>
        ifActive(() => {
          if (this.firstUse(currentEntry, id)) currentEntry.coordinator.resendPending();
        }),
      checkMissing: () => ifActive(() => currentEntry.coordinator.checkMissing()),
      observePublicationAttention: (attention) =>
        ifActive(() => currentEntry.coordinator.observePublicationAttention(attention)),
      resolveRetainedAttention: (recoveryId, currentRevision) =>
        record.active
          ? currentEntry.coordinator.resolveRetainedAttention(recoveryId, currentRevision)
          : Promise.resolve(false),
      reviewUnchangedRefusal: (currentRevision) =>
        record.active
          ? currentEntry.coordinator.reviewUnchangedRefusal(currentRevision)
          : Promise.resolve(false),
      noteMutationFailure: (error, mutationId) =>
        ifActive(() => currentEntry.coordinator.noteMutationFailure(error, mutationId)),
      release: () => this.release(currentEntry, record),
    };
  }

  /**
   * Saves every session whose file `select` picks, through each session's own
   * save pipeline, as a released last lease would. Sessions without a target
   * are never picked. A session nobody holds closes once saved, as after its release.
   */
  async flushWhere(
    select: (target: MarkdownPersistenceTarget) => boolean,
  ): Promise<ReadonlyArray<WorkspaceFileSessionFlushOutcome>> {
    const picked = [...this.entries.values()].filter(
      (entry): entry is SessionEntry<A, E> & { readonly target: MarkdownPersistenceTarget } =>
        entry.target !== undefined && select(entry.target),
    );
    return Promise.all(
      picked.map(async (entry): Promise<WorkspaceFileSessionFlushOutcome> => {
        const generation = entry.generation;
        if (await entry.coordinator.flush()) {
          this.retireIfClean(entry, generation);
          return { target: entry.target, saved: true };
        }
        return { target: entry.target, saved: false, problem: this.problemOf(entry) };
      }),
    );
  }

  /** The file of every session that has one. */
  sessionTargets(): ReadonlyArray<MarkdownPersistenceTarget> {
    return [...this.entries.values()].flatMap((entry) =>
      entry.target === undefined ? [] : [entry.target],
    );
  }

  /**
   * The sessions `select` picks whose text is not all saved, read at once:
   * edits not yet confirmed, a write in flight, a pending rename, or a save
   * problem awaiting review.
   */
  unsavedWhere(select: (target: MarkdownPersistenceTarget) => boolean): ReadonlyArray<{
    readonly target: MarkdownPersistenceTarget;
    readonly problem: WorkspaceFileSessionProblem | null;
  }> {
    return [...this.entries.values()].flatMap((entry) => {
      if (entry.target === undefined || !select(entry.target)) return [];
      const coordinator = entry.coordinator;
      const blocked = coordinator.requiresRecovery || coordinator.getRenameIntent() !== null;
      if (!blocked && !coordinator.hasPendingChanges) return [];
      return [{ target: entry.target, problem: blocked ? this.problemOf(entry) : null }];
    });
  }

  /** Why a session's flush left its text unsaved, from what the session last saw. */
  private problemOf(entry: SessionEntry<A, E>): WorkspaceFileSessionProblem {
    const attention = entry.coordinator.publicationAttention;
    if (attention !== null) return { kind: "save-failed", message: attention.message };
    if (entry.coordinator.getRenameIntent() !== null)
      return {
        kind: "save-failed",
        message: { translate: msg("A rename of this file has not finished.") },
      };
    const failure = entry.lastFailure;
    if (failure !== null && "result" in failure) {
      const kind = activeTransport(entry).classifyFailure?.(failure.result.cause);
      if (kind === "conflict") return { kind: "conflict" };
    }
    return { kind: "save-failed" };
  }

  get entryCount(): number {
    return this.entries.size;
  }

  /** Test-only cleanup for registries whose fake persistence never settles. */
  clear(): void {
    for (const entry of this.entries.values()) {
      entry.coordinator.retire();
      entry.unsubscribeWritable();
    }
    this.entries.clear();
  }

  private createEntry(
    options: WorkspaceFileSessionLeaseOptions<A, E>,
    transport: WorkspaceFileSessionTransport<A, E>,
  ): SessionEntry<A, E> {
    const { key, debounceMs, initialRevision, initialSource, journalStore } = options;
    const entry: SessionEntry<A, E> = {
      key,
      target: options.target,
      coordinator: null as unknown as WorkspaceFileSaveCoordinator<A, E>,
      leases: new Map<symbol, LeaseRecord<A, E>>(),
      pendingCallbacks: new Set<(pending: boolean) => void>(),
      fallbackTransport: transport,
      persistTransport: null,
      pending: false,
      lastFailure: null,
      restoredRefusal: false,
      usedResolutionIds: new Set(),
      generation: 0,
      unsubscribeWritable: () => undefined,
    };
    entry.coordinator = new WorkspaceFileSaveCoordinator({
      debounceMs,
      initialRevision,
      initialSource,
      journal: {
        key,
        store: {
          read: async (at) => {
            await this.retiring.get(at);
            return journalStore.read(at);
          },
          replace: (at, expected, next) => journalStore.replace(at, expected, next),
        },
      },
      ...(options.initialAttention === undefined
        ? {}
        : { initialAttention: options.initialAttention }),
      onRenameIntentChange: (intent) =>
        broadcast(entry, (callbacks) => callbacks.onRenameIntentChange?.(intent)),
      onRestoredSource: (contents) =>
        broadcast(entry, (callbacks) => callbacks.onRestoredSource?.(contents)),
      canPersist: () => activeTransport(entry).canPersist?.() !== false,
      persist: (contents, expectedRevision, mutationId, createOnly) => {
        const selected = activeTransport(entry);
        entry.persistTransport = selected;
        return createOnly
          ? selected.persist(contents, undefined, mutationId, true)
          : selected.persist(contents, expectedRevision, mutationId);
      },
      classifyFailure: (error) =>
        (entry.persistTransport ?? activeTransport(entry)).classifyFailure?.(error) ?? "terminal",
      describeAttention: (error, mutationId) =>
        (entry.persistTransport ?? activeTransport(entry)).describeAttention?.(error, mutationId) ??
        null,
      publicationOutcome: (error) =>
        (entry.persistTransport ?? activeTransport(entry)).publicationOutcome?.(error) ?? null,
      readForRecovery: () => {
        const read = activeTransport(entry).readForRecovery;
        if (!read) return Promise.reject(new Error("Retained file recovery is unavailable."));
        return read();
      },
      resolveRecovery: (review) => {
        const resolve = activeTransport(entry).resolveRecovery;
        if (!resolve) return Promise.reject(new Error("Retained file recovery is unavailable."));
        return resolve(review);
      },
      onAttentionChange: (attention) => {
        if (attention === null) {
          entry.lastFailure = null;
        }
        broadcast(entry, (callbacks) => callbacks.onAttentionChange?.(attention));
      },
      onRecoveryFailure: (error) => {
        entry.lastFailure = { error };
        broadcast(entry, (callbacks) => callbacks.onRecoveryFailure?.(error));
      },
      onReviewRequiredChange: (required) =>
        broadcast(entry, (callbacks) => callbacks.onReviewRequiredChange?.(required)),
      onCurrentMissingChange: (missing) =>
        broadcast(entry, (callbacks) => callbacks.onCurrentMissingChange?.(missing)),
      onRestoredRefusal: () => {
        entry.restoredRefusal = true;
        broadcast(entry, (callbacks) => callbacks.onRestoredRefusal?.());
      },
      revisionFromResult: (value) =>
        (entry.persistTransport ?? activeTransport(entry)).revisionFromResult(value),
      onPendingChange: (pending) => {
        entry.pending = pending;
        if (pending) {
          for (const lease of entry.leases.values()) {
            const callback = lease.callbacks.onPendingChange;
            if (!lease.active || callback === undefined || entry.pendingCallbacks.has(callback))
              continue;
            entry.pendingCallbacks.add(callback);
            callback(true);
          }
        } else {
          for (const callback of entry.pendingCallbacks) callback(false);
          entry.pendingCallbacks.clear();
        }
      },
      onConfirmed: (contents, value) => {
        const selected = entry.persistTransport ?? activeTransport(entry);
        entry.persistTransport = null;
        entry.lastFailure = null;
        entry.restoredRefusal = false;
        const confirmed = selected.onPersisted?.(contents, value) !== false;
        broadcast(entry, (callbacks) => callbacks.onConfirmed?.(contents, value));
        return confirmed;
      },
      onFailure: (contents, result) => {
        entry.persistTransport = null;
        entry.lastFailure = { contents, result };
        entry.restoredRefusal = false;
        broadcast(entry, (callbacks) => callbacks.onFailure?.(contents, result));
      },
      onResolutionApplied: (action) => {
        if (action === "discard") entry.lastFailure = null;
        entry.restoredRefusal = false;
        broadcast(entry, (callbacks) => callbacks.onResolutionApplied?.(action));
      },
    });
    if (options.subscribeWritable !== undefined)
      entry.unsubscribeWritable = options.subscribeWritable(() => this.writableAgain(entry));
    return entry;
  }

  /** A mounted file resumes its own saving; a released one finishes the flush its release began. */
  private writableAgain(entry: SessionEntry<A, E>): void {
    if (this.entries.get(entry.key) !== entry) return;
    if (entry.leases.size !== 0) entry.coordinator.resumeAfterReconnect();
    else void this.retireReleased(entry, entry.generation);
  }

  private resolve(
    entry: SessionEntry<A, E>,
    action: FileSaveResolutionAction,
    revision: string,
    id: number,
  ): void {
    if (!this.firstUse(entry, id)) return;
    if (entry.coordinator.choiceBlocked) return;
    if (action === "discard") entry.coordinator.discardPending(revision);
    else entry.coordinator.retryPending(revision);
  }

  /**
   * Views can replay a single click. A new click at the same revision is a new
   * choice, even if a failed re-read prevented the previous one from applying.
   */
  private firstUse(entry: SessionEntry<A, E>, id: number): boolean {
    if (entry.usedResolutionIds.has(id)) return false;
    entry.usedResolutionIds.add(id);
    return true;
  }

  private release(entry: SessionEntry<A, E>, record: LeaseRecord<A, E>): void {
    if (!record.active) return;
    record.active = false;
    entry.fallbackTransport = record.transport;
    entry.leases.delete(record.id);
    entry.generation += 1;
    if (record.suspended) {
      entry.coordinator.setSuspended(
        [...entry.leases.values()].some((lease) => lease.active && lease.suspended),
      );
    }
    if (entry.leases.size !== 0) return;

    const generation = entry.generation;
    void Promise.resolve().then(() => this.retireReleased(entry, generation));
  }

  /** Flushes a session nobody holds; once clean, its journal retires and the session closes. */
  private async retireReleased(entry: SessionEntry<A, E>, generation: number): Promise<void> {
    if (!this.unheldSince(entry, generation)) return;
    if (await entry.coordinator.flush()) this.retireIfClean(entry, generation);
  }

  /** No view has held the session since `generation`, and it is still the file's session. */
  private unheldSince(entry: SessionEntry<A, E>, generation: number): boolean {
    return (
      entry.leases.size === 0 &&
      entry.generation === generation &&
      this.entries.get(entry.key) === entry
    );
  }

  /**
   * After a flush that left it clean, a session no view has held since `generation` retires its
   * journal, stops following write access and closes.
   */
  private retireIfClean(entry: SessionEntry<A, E>, generation: number): void {
    if (entry.coordinator.hasRecoveryReceipt || !this.unheldSince(entry, generation)) return;
    const retirement = entry.coordinator.retireCleanJournal();
    this.entries.delete(entry.key);
    entry.unsubscribeWritable();
    this.retiring.set(entry.key, retirement);
    void retirement.finally(() => {
      if (this.retiring.get(entry.key) === retirement) this.retiring.delete(entry.key);
    });
  }
}
