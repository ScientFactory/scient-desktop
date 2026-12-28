import type { MarkdownPersistenceLease } from "../markdownEditor/persistence/markdownPersistenceRegistry";
import type { LatexSourceHistory } from "./LatexSourceStep";
import { invertLatexSourcePatches, latexOwnedSourcePatch } from "./latexSourceEditPlan";

interface PhysicalFile {
  documentId: string;
  editVersion: number;
  path: string;
  contents: string;
}

export interface SourceOwner {
  files?: readonly PhysicalFile[];
  documentId: string;
  editVersion: number;
  path: string;
}

function same(a: SourceOwner | undefined, b: SourceOwner) {
  return a?.documentId === b.documentId && a.editVersion === b.editVersion && a.path === b.path;
}

type Conflict = ReturnType<MarkdownPersistenceLease["getSnapshot"]>["conflict"] | undefined;

/** Typing goes on while a choice waits: the same conflict changes nothing about the draft. */
function sameConflict(a: Conflict, b: Conflict) {
  if (!a || !b) return !a && !b;
  return a.externalRevision === b.externalRevision && a.externalSource === b.externalSource;
}

// A single-use receipt between Pierre's accepted lease change and PM's
// projection. Never a second undo stack, and never a source of write authority.
export class SourceSessionHistory {
  // An unmounted shared editor must never expose stale native history.
  // A chapter without a shared owner keeps using its native history.
  private ownership = { shared: false, generation: 0 };
  private listeners = new Set<() => void>();
  readonly subscribeHistory = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };
  readonly historyState = () => this.ownership;

  // Each file has its own Pierre undo stack. Only remember stacks while
  // detached, and never carry them over to a fresh native generation.
  private readonly retainedNative = new Set<string>();
  retainNative(path: string, generation: number, hasSteps: boolean) {
    if (this.ownership.shared || generation !== this.ownership.generation) return;
    if (hasSteps) this.retainedNative.add(path);
    else this.retainedNative.delete(path);
  }

  private changeOwner(shared: boolean) {
    if (this.ownership.shared === shared) return;
    this.retainedNative.clear();
    this.ownership = { shared, generation: this.ownership.generation + (shared ? 0 : 1) };
    for (const notify of this.listeners) notify();
  }

  // Only a settled project can release shared ownership. A temporary unmount
  // leaves the shared history guard in place until its handler returns.
  resumeNative() {
    if (this.route || !this.ownership.shared) return;
    this.pending = undefined;
    this.writer = undefined;
    this.changeOwner(false);
  }
  private route: ((redo: boolean) => boolean) | null = null;

  readonly registerHistory = (
    route: ((redo: boolean) => boolean) | null,
    hasNativeSteps = false,
  ) => {
    this.route = route;
    // An edit made while Visual loaded exists only in Source. Do not
    // replace that undo stack with an empty one just because loading ended.
    if (route && !hasNativeSteps && this.retainedNative.size === 0) this.changeOwner(true);
  };

  visualEdited() {
    // From the first accepted Visual edit, native history is obsolete.
    if (this.route) this.changeOwner(true);
  }

  get ownsHistory() {
    return this.ownership.shared;
  }

  private replaying = false;
  /** While a Source key's Undo or Redo is being applied. */
  readonly isReplaying = () => this.replaying;

  replay(redo: boolean) {
    this.replaying = true;
    try {
      return this.route?.(redo) ?? false;
    } finally {
      this.replaying = false;
    }
  }

  private pending?:
    | { from: SourceOwner; before: string; to: SourceOwner; after: string; conflict: Conflict }
    | undefined;
  private writer: MarkdownPersistenceLease | undefined;
  constructor(private readonly source: MarkdownPersistenceLease) {}

  readonly accepted = (
    lease: MarkdownPersistenceLease,
    old: ReturnType<MarkdownPersistenceLease["getSnapshot"]>,
    text: string,
  ) => {
    const next = lease.getSnapshot();
    if (old.editVersion === next.editVersion) return;
    const path = lease.target.relativePath;
    const from = { documentId: lease.documentId, editVersion: old.editVersion, path };
    const prior = this.pending;
    this.pending = undefined;
    if (
      old.editingBlocked ||
      this.source.target.environmentId !== lease.target.environmentId ||
      this.source.target.cwd !== lease.target.cwd ||
      (path === this.source.target.relativePath && lease.documentId !== this.source.documentId) ||
      next.editVersion !== old.editVersion + 1 ||
      next.draftSource !== text ||
      !sameConflict(old.conflict, next.conflict) ||
      next.editingBlocked ||
      lease.getPendingInput()
    )
      return;
    const base =
      prior &&
      same(prior.to, from) &&
      prior.after === old.draftSource &&
      sameConflict(prior.conflict, old.conflict)
        ? prior
        : { from, before: old.draftSource };
    this.writer = lease;
    this.pending = {
      from: base.from,
      before: base.before,
      to: { ...from, editVersion: next.editVersion },
      after: text,
      conflict: next.conflict,
    };
  };

  take(
    previous: SourceOwner | undefined,
    owner: SourceOwner | undefined,
    before: string | undefined | null,
    after: string | undefined | null,
    projectedBefore: string,
    projectedAfter: string,
  ): LatexSourceHistory | null {
    const receipt = this.pending;
    this.pending = undefined;
    const writer = this.writer;
    this.writer = undefined;
    if (
      !writer ||
      !receipt ||
      !owner ||
      !previous ||
      owner.documentId !== this.source.documentId ||
      previous.documentId !== owner.documentId ||
      previous.path !== owner.path ||
      this.source.target.relativePath !== owner.path
    )
      return null;
    if (previous.files || owner.files) {
      const from = previous.files,
        to = owner.files;
      if (
        !from ||
        !to ||
        from.length !== to.length ||
        new Set(from.map((file) => file.path)).size !== from.length ||
        new Set(to.map((file) => file.path)).size !== to.length
      )
        return null;
      // Every other physical owner must be unchanged, even after an ABA edit.
      for (const file of from) {
        const now = to.find((next) => next.path === file.path);
        if (!now || now.documentId !== file.documentId) return null;
        if (file.path === receipt.to.path) {
          if (!same(file, receipt.from) || !same(now, receipt.to)) return null;
          before = file.contents;
          after = now.contents;
        } else if (!same(file, now) || file.contents !== now.contents) return null;
      }
      if (!from.some((file) => file.path === receipt.from.path)) return null;
    } else if (!same(previous, receipt.from) || !same(owner, receipt.to)) return null;
    if (before == null || after == null || before !== receipt.before || after !== receipt.after)
      return null;
    const state = writer.getSnapshot();
    if (
      state.editVersion !== receipt.to.editVersion ||
      state.draftSource !== after ||
      !sameConflict(state.conflict, receipt.conflict) ||
      state.editingBlocked ||
      writer.getPendingInput() ||
      writer.target.relativePath !== receipt.to.path ||
      writer.documentId !== receipt.to.documentId
    )
      return null;
    // Never diff an assembled document back into the physical file.
    const patch = latexOwnedSourcePatch(before, 0, before.length, after);
    if (!patch) return null;
    const { path, documentId } = receipt.to;
    return {
      edit: {
        source: projectedBefore,
        patches: [],
        physical: [{ path, documentId, source: before, patches: [patch] }],
      },
      inverse: {
        source: projectedAfter,
        patches: [],
        physical: [
          { path, documentId, source: after, patches: invertLatexSourcePatches(before, [patch]) },
        ],
      },
    };
  }
}
