// SCIENT-OWNED: what a failed ChatGPT or Accounts dictation heard belongs to its draft. A Retry that
// reaches the draft supersedes it; any other end adds the heard text as it is (spelled, never cleaned
// up or sent) and releases its audio. A stored draft takes it at once, so it is saved, promoted and
// deleted with the draft; a draft with no stored copy waits in memory for an editor that shows it.

import { resolveTranscriptCommit } from "@t3tools/client-runtime/voice-input";

import type { VoiceInputTarget } from "../../speech/voiceInputSession";

/** The draft a recovery lands in: the target that recorded it, or an editor showing that draft. */
export type DictationRecoveryDraft = Pick<
  VoiceInputTarget,
  "ownerKey" | "readContext" | "readDraft" | "commitDraft" | "accepts" | "stored"
>;

type DraftText = NonNullable<ReturnType<VoiceInputTarget["readDraft"]>>;
type StoredDraft = NonNullable<DictationRecoveryDraft["stored"]>;

type Source = {
  /** The spelled text the pieces transcribed so far. */
  readonly heard: () => string;
  /** Drops the audio kept for Retry. */
  readonly release: () => void;
};

export class DictationRecovery {
  readonly ownerKey: string;
  readonly environmentId: string;
  /** Until its fate is decided, the failed dictation's pieces. */
  source: Source | null;
  /** The text the draft still has to take once decided; empty when nothing is owed. */
  text: string | null = null;
  /** Where its text goes instead, once its draft was sent without it. */
  redirect: StoredDraft | null = null;

  constructor(
    /** The draft the dictation was for. */
    readonly draft: DictationRecoveryDraft,
    readonly locale: string,
    source: Source,
  ) {
    this.ownerKey = draft.ownerKey;
    this.environmentId = draft.readContext().environmentId;
    this.source = source;
    waiting.add(this);
  }

  /** Its fate is not decided yet: its pieces may still be retried. */
  get open(): boolean {
    return this.source !== null;
  }
}

/** Recoveries whose text has not reached a draft yet: undecided ones, then those still owed. */
const waiting = new Set<DictationRecovery>();
/** Decided recoveries whose draft has not taken their text yet. */
const owed = new Set<DictationRecovery>();
const listeners = new Set<() => void>();

/** Adds `text` after the selection, so text the person selected is never replaced. */
function insert(
  recovery: DictationRecovery,
  current: DraftText,
  text: string,
  commit: (text: string, selection: DraftText["selection"]) => void,
): void {
  const at = {
    ownerKey: recovery.ownerKey,
    text: current.text,
    selection: { start: current.selection.end, end: current.selection.end },
  };
  const result = resolveTranscriptCommit(at, at, text, recovery.locale);
  if (result.kind === "commit") commit(result.text, result.selection);
}

/** Adds `text` at the end of a stored draft; a deleted draft has none to add to. */
function insertStored(recovery: DictationRecovery, { read, commit }: StoredDraft, text: string) {
  const stored = read();
  if (stored === null) return;
  const end = { start: stored.length, end: stored.length };
  insert(recovery, { text: stored, selection: end }, text, (next) => commit(next));
}

/** Lands `recovery` in `draft` if it is the original draft and can take text now. */
function deliver(recovery: DictationRecovery, draft: DictationRecoveryDraft): boolean {
  const text = recovery.text ?? "";
  if (text.trim()) {
    if (recovery.redirect) insertStored(recovery, recovery.redirect, text);
    else {
      if (draft.ownerKey !== recovery.ownerKey) return false;
      const shown =
        draft.readContext().environmentId === recovery.environmentId && draft.accepts?.() !== false
          ? draft.readDraft()
          : null;
      if (shown) insert(recovery, shown, text, draft.commitDraft);
      // Its stored copy keeps the text: it follows a promoted draft, and a deleted one has none.
      else if (draft.stored) insertStored(recovery, draft.stored, text);
      else return false;
    }
  }
  recovery.text = "";
  owed.delete(recovery);
  waiting.delete(recovery);
  return true;
}

/**
 * Decides a failed dictation's fate once: `retried` when a Retry's transcript reached the draft,
 * `kept` otherwise. Returns the heard text this call kept, if any. Calling it again only retries
 * the delivery, so nothing is inserted twice.
 */
export function settleDictationRecovery(
  recovery: DictationRecovery,
  outcome: "retried" | "kept",
): string | null {
  let kept: string | null = null;
  const source = recovery.source;
  if (source) {
    recovery.source = null;
    kept = outcome === "kept" ? source.heard() : "";
    recovery.text = kept;
    source.release();
  }
  if (!deliver(recovery, recovery.draft) && !owed.has(recovery)) {
    owed.add(recovery);
    for (const listener of listeners) listener();
  }
  return kept?.trim() ? kept : null;
}

/** An editor that can take text collects what failed dictations kept for its draft. */
export function deliverDictationRecoveries(draft: DictationRecoveryDraft): void {
  for (const recovery of owed) deliver(recovery, draft);
}

/**
 * Sends what failed dictations for the matching drafts still hold to `stored` instead, as when their
 * draft was sent without it; null sends it back to their own draft.
 */
export function redirectDictationRecoveries(
  matches: (ownerKey: string) => boolean,
  stored: StoredDraft | null,
): void {
  for (const recovery of waiting) if (matches(recovery.ownerKey)) recovery.redirect = stored;
}

/** Notifies when a recovery's text starts waiting for its draft. */
export function subscribeDictationRecoveries(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
