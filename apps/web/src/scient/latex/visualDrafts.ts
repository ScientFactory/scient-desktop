import * as Schema from "effect/Schema";
import {
  getLocalStorageItem,
  setLocalStorageItem,
  removeLocalStorageItem,
} from "~/hooks/useLocalStorage";

const SourceDraft = Schema.Struct({ source: Schema.String, baseRevision: Schema.String });
// One atomic replacement for all unsaved physical sources, independent of
// their own coalesced timers. A project is never a single writable source.
const ProjectDraft = Schema.Struct({
  source: Schema.Null,
  baseRevision: Schema.String,
  files: Schema.NonEmptyArray(Schema.Struct({ path: Schema.String, ...SourceDraft.fields })),
});
export type ProjectDraft = typeof ProjectDraft.Type;
export const isProjectDraft = Schema.is(ProjectDraft);
const Draft = Schema.Union([SourceDraft, ProjectDraft]);
type Draft = typeof Draft.Type;
const DraftJson = Schema.fromJsonString(Draft);
const encodeDraft = Schema.encodeSync(DraftJson);
const decodeDraft = Schema.decodeSync(DraftJson);

// This window's checkpoints that are not written yet. Anything written is read
// from storage each time, because other windows share it.
export interface VisualCheckpoint {
  /** The whole document it was made for; null once a file's draft was given up. */
  readonly source: string | null;
  readonly draft: Draft;
}
interface IncomingSource {
  readonly source: string;
  readonly matchesProject?: ((draft: ProjectDraft) => boolean) | undefined;
  readonly projectPaths?: readonly string[] | undefined;
}
interface VisualDraftPredecessor extends IncomingSource {
  readonly retainsFile?: (path: string) => boolean;
}
const drafts = new Map<string, VisualCheckpoint>();
// Only a successful write or adoption of accepted source owns a stored identity.
// Observing another window's record does not authorize replacing it.
const written = new Map<
  string,
  {
    identity: string;
    checkpoint: VisualCheckpoint;
    stored: Draft;
    physicalPaths: readonly string[];
  }
>();
const superseded = new Map<string, string>();
const pending = new Map<string, ReturnType<typeof setTimeout>>();
// Stored records that wait in their slot for the user's choice.
const held = new Map<string, Draft>();
const same = Schema.toEquivalence(Draft);
const storageKey = (key: string) => `scient:latex-visual-draft:source:${key}`;

function visualDraftProjectPaths(revision: string | null): readonly string[] {
  if (!revision?.startsWith("[[")) return [];
  try {
    const vector: unknown = JSON.parse(revision);
    if (!Array.isArray(vector)) return [];
    const paths = vector.flatMap((row: unknown) =>
      Array.isArray(row) && typeof row[0] === "string" ? [row[0]] : [],
    );
    return paths.length === vector.length ? paths : [];
  } catch {
    return [];
  }
}

export function visualDraftMatchesSource(draft: Draft, source: IncomingSource): boolean {
  if (draft.source === null) return source.matchesProject?.(draft) === true;
  if (draft.source !== source.source) return false;
  const paths = visualDraftProjectPaths(draft.baseRevision);
  return (
    paths.length < 2 ||
    (paths.length === source.projectPaths?.length &&
      paths.every((path, index) => path === source.projectPaths?.[index]))
  );
}

function matchesSource(checkpoint: VisualCheckpoint, source: IncomingSource): boolean {
  return checkpoint.source === source.source && visualDraftMatchesSource(checkpoint.draft, source);
}

function rememberWritten(
  key: string,
  identity: string,
  checkpoint: VisualCheckpoint,
  stored: Draft,
) {
  const paths = visualDraftProjectPaths(checkpoint.draft.baseRevision);
  const physicalPaths =
    checkpoint.draft.source === null
      ? checkpoint.draft.files.map((file) => file.path)
      : paths.length > 1
        ? paths
        : [];
  written.set(key, { identity, checkpoint, stored, physicalPaths });
}

/** One source copy, coalesced off the input path. Workspace saving owns durability. */
export function checkpointVisualDraft(
  key: string,
  source: string,
  baseRevision: string,
  files?: ProjectDraft["files"],
  previous?: VisualDraftPredecessor,
): VisualCheckpoint | null {
  const draft = files ? { source: null, baseRevision, files } : { source, baseRevision };
  const queued = drafts.get(key);
  const owned = written.get(key);
  // An accepted edit can supersede an owned checkpoint across a remount or
  // save acknowledgement. For per-file copies, unrelated chapters may have
  // changed since the checkpoint. Only the dirty files must still match.
  // Storage operations still check its exact identity.
  if (
    previous &&
    owned &&
    !held.has(key) &&
    owned.physicalPaths.every((path) => previous.retainsFile?.(path)) &&
    (visualDraftMatchesSource(owned.checkpoint.draft, previous) ||
      (queued &&
        superseded.get(key) === owned.identity &&
        visualDraftMatchesSource(queued.draft, previous)))
  ) {
    superseded.set(key, owned.identity);
  } else if (!queued || queued.source !== source || !same(queued.draft, draft)) {
    superseded.delete(key);
  }
  const checkpoint = { source, draft };
  drafts.set(key, checkpoint);
  if (!pending.has(key))
    pending.set(
      key,
      setTimeout(() => flushVisualDraft(key), 200),
    );
  return files ? checkpoint : null;
}

/** Flush on exit, or before handing an unconverted typing draft to source recovery. */
export function flushVisualDraft(key: string): boolean {
  clearTimeout(pending.get(key));
  pending.delete(key);
  const checkpoint = drafts.get(key);
  if (!checkpoint) return true;
  try {
    let { draft } = checkpoint;
    let nextIdentity = encodeDraft(draft);
    if (occupiedByHeldDraft(key, draft)) return false;
    const identity = localStorage.getItem(storageKey(key));
    const owned = written.get(key);
    // A project copy can contain edits to a chapter the new graph no longer
    // owns. Keep it until recovery parks it or a proved successor replaces it.
    const replacesOwned =
      owned &&
      identity === owned.identity &&
      (owned.physicalPaths.length === 0 || superseded.get(key) === identity);
    if (identity !== null && !replacesOwned && !same(decodeDraft(identity), draft)) {
      window.dispatchEvent(new CustomEvent("scient-latex-recovery-error", { detail: key }));
      return false;
    }
    try {
      localStorage.setItem(storageKey(key), nextIdentity);
    } catch (error) {
      // Keep physical ownership across reloads, even for tiny books. Only
      // sacrifice it when the alternative is losing the checkpoint entirely.
      if (
        !(error instanceof DOMException && error.name === "QuotaExceededError") ||
        draft.source !== null ||
        checkpoint.source === null ||
        checkpoint.source.length >= nextIdentity.length
      )
        throw error;
      const full = { source: checkpoint.source, baseRevision: draft.baseRevision };
      const encoded = encodeDraft(full);
      if (
        encoded.length >= nextIdentity.length ||
        localStorage.getItem(storageKey(key)) !== identity
      )
        throw error;
      localStorage.setItem(storageKey(key), encoded);
      draft = full;
      nextIdentity = encoded;
    }
    // Another window's replacement is not an acknowledgement of our write.
    if (localStorage.getItem(storageKey(key)) !== nextIdentity) {
      window.dispatchEvent(new CustomEvent("scient-latex-recovery-error", { detail: key }));
      return false;
    }
    rememberWritten(key, nextIdentity, checkpoint, draft);
    superseded.delete(key);
    drafts.delete(key);
    return true;
  } catch {
    window.dispatchEvent(new CustomEvent("scient-latex-recovery-error", { detail: key }));
    return false;
  }
}

/** The record in storage now, ignoring this window's unwritten checkpoint. */
export function readPersistedVisualDraft(key: string): Draft | null {
  try {
    return getLocalStorageItem(storageKey(key), Draft);
  } catch {
    return null;
  }
}

function removePersisted(key: string): boolean {
  try {
    removeLocalStorageItem(storageKey(key));
    written.delete(key);
    superseded.delete(key);
    return true;
  } catch {
    window.dispatchEvent(new CustomEvent("scient-latex-recovery-error", { detail: key }));
    return false;
  }
}

function dropUnwritten(key: string): void {
  clearTimeout(pending.get(key));
  pending.delete(key);
  drafts.delete(key);
  written.delete(key);
  superseded.delete(key);
}

function occupiedByHeldDraft(key: string, incoming: Draft): boolean {
  const occupant = held.get(key);
  if (!occupant) return false;
  const persisted = readPersistedVisualDraft(key);
  if (!persisted || !same(persisted, occupant)) {
    // No longer the record that was held: the slot follows the ordinary rules again.
    held.delete(key);
    return false;
  }
  return !same(incoming, occupant);
}

/**
 * Hold belongs to the offered stored record across all editors, not its presenting view. Prevent
 * checkpoints overwriting it until applied/discarded/parked/saved-clear or replacement by another
 * window.
 */
export function holdPersistedVisualDraft(key: string, draft: Draft): void {
  held.set(key, draft);
}

export function releasePersistedVisualDraft(key: string): void {
  held.delete(key);
}

export function clearVisualDraft(key: string): void {
  held.delete(key);
  dropUnwritten(key);
  removePersisted(key);
}

function ownsPredecessor(key: string, stored: Draft): boolean {
  const identity = superseded.get(key);
  const owned = written.get(key);
  if (!identity || owned?.identity !== identity || held.has(key) || !same(owned.stored, stored))
    return false;
  try {
    return localStorage.getItem(storageKey(key)) === identity;
  } catch {
    return false;
  }
}

/** Reconcile a view with an accepted edit whose checkpoint is still queued.
 * Only advance an exact, owned predecessor. Leave unrelated records for recovery. */
export function readStartupVisualDraft(key: string, incoming: IncomingSource): Draft | null {
  const stored = readPersistedVisualDraft(key);
  const latest = drafts.get(key);
  if (stored && latest && matchesSource(latest, incoming) && ownsPredecessor(key, stored)) {
    if (flushVisualDraft(key)) return readPersistedVisualDraft(key);
    const remaining = readPersistedVisualDraft(key);
    // Leave the last durable copy available on restart if persisting the new
    // edit fails. It is still superseded in the live view unless replaced.
    return remaining && ownsPredecessor(key, remaining) ? null : remaining;
  }
  return stored;
}

export function flushVisualDraftForSource(key: string, incoming: IncomingSource): void {
  const latest = drafts.get(key);
  if (latest && matchesSource(latest, incoming)) flushVisualDraft(key);
}

/** Judge the two slots independently unless the settled checkpoint also
 * superseded this lease's exact stored predecessor. */
function clearMatching(key: string, matches: (draft: Draft) => boolean): boolean {
  const unwritten = drafts.get(key)?.draft;
  const persisted = readPersistedVisualDraft(key);
  const unwrittenMatches = unwritten !== undefined && matches(unwritten);
  const persistedMatches =
    persisted !== null &&
    (matches(persisted) || (unwrittenMatches && ownsPredecessor(key, persisted)));
  if (unwrittenMatches) dropUnwritten(key);
  const removed = persistedMatches && removePersisted(key);
  return unwrittenMatches || removed;
}

export function confirmVisualDraft(
  key: string,
  source: string,
  saved?: (path: string, source: string) => boolean,
  projectPaths?: readonly string[],
): boolean {
  return clearMatching(key, (draft) =>
    draft.source !== null
      ? visualDraftMatchesSource(draft, { source, projectPaths })
      : draft.files.every((file) => saved?.(file.path, file.source)),
  );
}

export function discardVisualDraft(key: string, discarded: Draft): boolean {
  return clearMatching(key, (draft) => same(draft, discarded));
}

// Whole-source records (including older versions) use the same revision
// vector as compact ones. A book can reopen with just its root remaining.
export function assembledRevision(revision: string | null): boolean {
  if (!revision?.startsWith("[[")) return false;
  try {
    const files: unknown = JSON.parse(revision);
    return Array.isArray(files) && files.length > 1 && files.every(Array.isArray);
  } catch {
    return false;
  }
}

/** `revisions` of a project, `[[path, revision], …]`, with the one of `path` moved on. */
function movedRevision(revisions: string, path: string, revision: string): string {
  try {
    return JSON.stringify(
      (JSON.parse(revisions) as [string, string][]).map((entry) =>
        entry[0] === path ? [path, revision] : entry,
      ),
    );
  } catch {
    return revisions;
  }
}

/**
 * Drop only the rejected file across projects with this prefix. Split a whole book
 * only when this window still owns its exact per-file checkpoint.
 */
export function discardFileDraft(
  projects: string,
  path: string,
  discarded: string,
  revision: string,
): void {
  const without = (draft: Draft, root: string, own: boolean): Draft | null => {
    const given = (source: string) => own || source === discarded;
    if (draft.source !== null) {
      if (root !== path || assembledRevision(draft.baseRevision)) return draft;
      if (given(draft.source)) return null;
      // Assembly stops at the end of the document. A reloaded Source
      // lease still has the physical line ending that follows it.
      const paths = visualDraftProjectPaths(draft.baseRevision);
      return paths.length === 1 &&
        paths[0] === path &&
        /\\end\s*\{document\}$/u.test(draft.source) &&
        (discarded === draft.source + "\n" || discarded === draft.source + "\r\n")
        ? null
        : draft;
    }
    const files = draft.files.filter((file) => file.path !== path || !given(file.source));
    if (files.length === draft.files.length) return draft;
    const [first, ...others] = files;
    if (!first) return null;
    const baseRevision = movedRevision(draft.baseRevision, path, revision);
    return { source: null, baseRevision, files: [first, ...others] };
  };
  const slots = storageKey(projects);
  const keys = new Set([...drafts.keys()].filter((key) => key.startsWith(projects)));
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const slot = localStorage.key(index);
      if (slot?.startsWith(slots)) keys.add(projects + slot.slice(slots.length));
    }
  } catch {
    // Storage that cannot be read offers nothing either.
  }
  for (const key of keys) {
    const root = key.slice(projects.length);
    const owned = written.get(key);
    const waiting = drafts.get(key);
    if (waiting) {
      const left = without(waiting.draft, root, false);
      if (left === null) {
        clearTimeout(pending.get(key));
        pending.delete(key);
        drafts.delete(key);
        superseded.delete(key);
      } else if (left !== waiting.draft) drafts.set(key, { source: null, draft: left });
    }
    if (held.has(key)) continue;
    const slot = storageKey(key);
    try {
      // Decided from one read. Another window may store newer work meanwhile: that stays.
      const read = localStorage.getItem(slot);
      if (read === null) continue;
      const stored = decodeDraft(read);
      // This window's own record may still say what was typed a moment before.
      const own = read === owned?.identity;
      // A short book may have been encoded as one text to save space. Use
      // its physical sources only while the stored identity is still ours.
      const original = own ? owned.checkpoint.draft : stored;
      const left = without(original, root, own);
      if (left === original) continue;
      const identity = left && encodeDraft(left);
      if (localStorage.getItem(slot) !== read) continue;
      if (identity === null) removePersisted(key);
      else localStorage.setItem(slot, identity);
      if (own && left && identity) {
        rememberWritten(key, identity, { source: null, draft: left }, left);
        // A queued edit allowed to replace the original can replace its remaining files.
        if (superseded.get(key) === read) superseded.set(key, identity);
      } else written.delete(key);
    } catch {
      window.dispatchEvent(new CustomEvent("scient-latex-recovery-error", { detail: key }));
    }
  }
}

/**
 * Store a record only where the slot is empty or already holds it. A slot that
 * holds a different record is never taken: that record may be the only copy of
 * someone's unsaved work.
 */
export function storeVisualDraftInFreeSlot(key: string, draft: Draft): boolean {
  try {
    // An unreadable record still occupies the slot. Leave even an equivalent
    // record intact so its exact identity survives another window's retry.
    const raw = localStorage.getItem(storageKey(key));
    if (raw !== null) return same(decodeDraft(raw), draft);
    setLocalStorageItem(storageKey(key), draft, Draft);
    return true;
  } catch {
    return false;
  }
}

/** A checkpoint already represented by accepted source can remain its live draft. */
export function adoptPersistedVisualDraft(key: string, source: string, draft: Draft): void {
  try {
    const identity = localStorage.getItem(storageKey(key));
    if (identity === null) return;
    const owned = written.get(key);
    if (owned?.identity === identity) {
      // A matched compact record can be represented by a newer assembly with
      // different clean neighbors. Keep its original physical checkpoint.
      if (same(owned.stored, draft)) {
        written.set(key, { ...owned, checkpoint: { ...owned.checkpoint, source } });
      }
      return;
    }
    const persisted = decodeDraft(identity);
    if (same(persisted, draft)) {
      rememberWritten(key, identity, { source, draft }, persisted);
    }
  } catch {
    window.dispatchEvent(new CustomEvent("scient-latex-recovery-error", { detail: key }));
  }
}

/** Find the checkpoint for the buffer being replaced, including a queued write. */
export function readVisualDraftForSource(
  key: string,
  source: string,
  projection?: VisualCheckpoint | null,
  incoming?: IncomingSource,
): typeof SourceDraft.Type | null {
  const persisted = incoming
    ? readStartupVisualDraft(key, incoming)
    : readPersistedVisualDraft(key);
  const unwritten = drafts.get(key);
  if (unwritten?.source === source) return { source, baseRevision: unwritten.draft.baseRevision };
  if (persisted && projection?.source === source && same(persisted, projection.draft))
    return { source, baseRevision: persisted.baseRevision };
  return persisted?.source === source ? persisted : null;
}

/** Remove the persisted record only if it is still exactly `draft`; unwritten checkpoints stay. */
export function removePersistedVisualDraft(key: string, draft: Draft): boolean {
  const persisted = readPersistedVisualDraft(key);
  if (!persisted || !same(persisted, draft)) return false;
  return removePersisted(key);
}
