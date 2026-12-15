import { ComposerContextRecord, ForwardCompatibleArray } from "@t3tools/contracts";
import {
  collectComposerContextReferences,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import * as Schema from "effect/Schema";
import { create } from "zustand";

import {
  PersistedComposerFileAttachment,
  PersistedComposerImageAttachment,
} from "./composerDraftStore";
import { removeInlineContextReference } from "./lib/composerContextReferences";
import { createMemoryStorage, type StateStorage } from "./lib/storage";
// SCIENT-FORK:START — app windows share the stash; adopt the entries other windows wrote.
import { onStorageKey } from "./scient/multiWindow/crossWindowMerge";
import { createPromptStashWindowSync } from "./scient/multiWindow/promptStashSync";
// SCIENT-FORK:END

export const PROMPT_STASH_STORAGE_KEY = "t3code:prompt-stash:v2";
const LEGACY_PROMPT_STASH_STORAGE_KEY = "t3code:prompt-stash:v1";
const PROMPT_STASH_STORAGE_VERSION = 2;

// A sanity bound; storage quota is the real limit and reports its own failure.
export const MAX_STASH_ENTRIES = 100;
// Share localStorage's ~5MB quota with drafts; record oversized attachments in droppedImageNames.
export const MAX_STASH_ENTRY_ATTACHMENT_CHARS = 2_700_000;

const StashEntrySchema = Schema.Struct({
  // SCIENT-FORK:START — a stash saved by older Scient builds references a queue-edit journal.
  queueEditKey: Schema.optionalKey(Schema.String),
  queueEditSide: Schema.optionalKey(Schema.Literals(["ordinary", "edited"])),
  // SCIENT-FORK:END
  id: Schema.String,
  createdAt: Schema.String,
  prompt: Schema.String,
  attachments: Schema.Array(PersistedComposerImageAttachment),
  files: Schema.optionalKey(Schema.Array(PersistedComposerFileAttachment)),
  droppedImageNames: Schema.Array(Schema.String),
  unreadableImageNames: Schema.optionalKey(Schema.Array(Schema.String)),
  pendingImageCount: Schema.optionalKey(Schema.Number),
  records: Schema.optionalKey(ForwardCompatibleArray(ComposerContextRecord)),
  /** Asked of the agent (Ask the agent), so restoring it never sends it to the room. */
  agentOnly: Schema.optionalKey(Schema.Boolean),
});
export type PromptStashEntry = typeof StashEntrySchema.Type;

const PersistedPromptStashState = Schema.Struct({
  entries: Schema.Array(StashEntrySchema),
});
type PersistedPromptStashState = typeof PersistedPromptStashState.Type;

const decodePersistedPromptStashState = Schema.decodeUnknownSync(PersistedPromptStashState);

// Encoders cannot survive reload; clear orphaned counts so entries remain restorable.
function clearOrphanedPendingImages(entry: PromptStashEntry): PromptStashEntry {
  if (!entry.pendingImageCount) return entry;
  let prompt = entry.prompt;
  for (const { kind, contextId } of collectComposerContextReferences(entry.prompt)) {
    if (kind === "image") prompt = removeInlineContextReference(prompt, contextId).prompt;
  }
  const cleared = {
    ...entry,
    prompt,
    pendingImageCount: 0,
    unreadableImageNames: [
      ...(entry.unreadableImageNames ?? []),
      ...Array.from(
        { length: entry.pendingImageCount },
        (_, index) => `image ${index + 1} (not saved before reload)`,
      ),
    ],
  };
  // SCIENT-FORK:START — another app window may still be encoding these images; see orphanCleanups.
  orphanCleanups.set(entry.id, { stored: entry, cleared });
  // SCIENT-FORK:END
  return cleared;
}

export function partitionStashAttachments(
  attachments: ReadonlyArray<PersistedComposerImageAttachment>,
): {
  kept: PersistedComposerImageAttachment[];
  droppedNames: string[];
} {
  const kept: PersistedComposerImageAttachment[] = [];
  const droppedNames: string[] = [];
  let usedChars = 0;
  for (const attachment of attachments) {
    if (usedChars + attachment.dataUrl.length > MAX_STASH_ENTRY_ATTACHMENT_CHARS) {
      droppedNames.push(attachment.name);
      continue;
    }
    usedChars += attachment.dataUrl.length;
    kept.push(attachment);
  }
  return { kept, droppedNames };
}

// Accessing localStorage itself can throw SecurityError before get/set.
function resolveBaseStorage(): { storage: StateStorage; durable: boolean } {
  try {
    if (typeof localStorage !== "undefined") {
      return { storage: localStorage, durable: true };
    }
  } catch {}
  return { storage: createMemoryStorage(), durable: false };
}

const { storage: baseStashStorage, durable: storageIsDurable } = resolveBaseStorage();

const unpersistedFinalizedEntryIds = new Set<string>();
// SCIENT-FORK:START — a failed take removes the entry in memory until the next successful save.
const unpersistedTakenEntryIds = new Set<string>();
// SCIENT-FORK:END

// Clear the composer only after a durable write; debounce cannot confirm durability.
function persistEntries(entries: ReadonlyArray<PromptStashEntry>): {
  written: boolean;
  durable: boolean;
} {
  try {
    // SCIENT-FORK:START — another app window may still be encoding an entry cleaned up here.
    const storedEntries = toStoredEntries(entries);
    baseStashStorage.setItem(
      PROMPT_STASH_STORAGE_KEY,
      JSON.stringify({
        version: PROMPT_STASH_STORAGE_VERSION,
        state: { entries: storedEntries },
      }),
    );
    // SCIENT-FORK:END
    unpersistedFinalizedEntryIds.clear();
    // SCIENT-FORK:START — app windows share the stash; what this window holds is now stored.
    unpersistedTakenEntryIds.clear();
    stashWindowSync.didWrite(storedEntries);
    const storedIds = new Set(storedEntries.map((entry) => entry.id));
    for (const id of orphanCleanups.keys()) {
      if (!storedIds.has(id)) orphanCleanups.delete(id);
    }
    // SCIENT-FORK:END
    return { written: true, durable: storageIsDurable };
  } catch (error) {
    console.error("[PROMPT-STASH] Could not persist stash (storage quota?).", error);
    return { written: false, durable: false };
  }
}

function readStoredEntries(): ReadonlyArray<PromptStashEntry> | null {
  try {
    const raw = baseStashStorage.getItem(PROMPT_STASH_STORAGE_KEY);
    if (raw === null) return [];
    if (typeof raw !== "string" || raw.length === 0) return null;
    const parsed: unknown = JSON.parse(raw);
    const state = (parsed as { state?: unknown } | null)?.state;
    if (!state) return null;
    return decodePersistedPromptStashState(state).entries;
  } catch {
    return null;
  }
}

function readPersistedEntries(): ReadonlyArray<PromptStashEntry> | null {
  return readStoredEntries()?.map(clearOrphanedPendingImages) ?? null;
}

/**
 * Starts each write from storage so other tabs' stashes, takes and finalized images survive.
 * Local encoding and failed finalize writes retain ownership while the stored entry exists.
 */
function latestEntries(memory: ReadonlyArray<PromptStashEntry>): ReadonlyArray<PromptStashEntry> {
  const stored = readStoredEntries();
  if (!stored) return memory;
  const storedIds = new Set(stored.map((entry) => entry.id));
  for (const id of unpersistedFinalizedEntryIds) {
    if (!storedIds.has(id)) unpersistedFinalizedEntryIds.delete(id);
  }
  // SCIENT-FORK:START — another window can add entries between adoption and this read.
  // Exclude only takes this window couldn't persist, never an ID missing from the earlier read.
  for (const id of unpersistedTakenEntryIds) {
    if (!storedIds.has(id)) unpersistedTakenEntryIds.delete(id);
  }
  const remaining = stored.filter((entry) => !unpersistedTakenEntryIds.has(entry.id));
  // SCIENT-FORK:END
  const memoryById = new Map(memory.map((entry) => [entry.id, entry]));
  return remaining.map((entry) => {
    const local = memoryById.get(entry.id);
    // SCIENT-FORK:START — an adopted pending image can finish in its owning window
    // between reads. A saved final image supersedes that pending snapshot.
    if (local && (entry.pendingImageCount || unpersistedFinalizedEntryIds.has(entry.id))) {
      return local;
    }
    // SCIENT-FORK:END
    return clearOrphanedPendingImages(entry);
  });
}

// SCIENT-FORK:START — app windows share the stash, including unsaved removals.
const stashWindowSync = createPromptStashWindowSync(readStoredEntries);

/**
 * Pending images cleared on load, keyed by entry id. Encoders do not survive a reload, but the
 * window that stashed the entry may still be open and about to finish them. The clearing is
 * only how this window shows the entry: what it stores, and what window sync compares, stays the
 * stored entry until this window changes or takes it, or the encoding window finishes it.
 */
const orphanCleanups = new Map<
  string,
  { readonly stored: PromptStashEntry; readonly cleared: PromptStashEntry }
>();

function toStoredEntries(entries: ReadonlyArray<PromptStashEntry>): PromptStashEntry[] {
  return entries.map((entry) => {
    const cleanup = orphanCleanups.get(entry.id);
    return cleanup?.cleared === entry ? cleanup.stored : entry;
  });
}

function fromStoredEntries(entries: ReadonlyArray<PromptStashEntry>): PromptStashEntry[] {
  return entries.map((entry) => {
    const cleanup = orphanCleanups.get(entry.id);
    return cleanup?.stored === entry ? cleanup.cleared : entry;
  });
}
// SCIENT-FORK:END

interface PromptStashStoreState {
  entries: ReadonlyArray<PromptStashEntry>;
  stashEntry: (entry: PromptStashEntry) => {
    /** True when the stash already holds MAX_STASH_ENTRIES; nothing was written. */
    full: boolean;
    /** False when the write failed outright (e.g. quota or a full stash); nothing was kept. */
    written: boolean;
    /** False for failed writes or in-memory fallback; the entry will not survive reload. */
    durable: boolean;
  };
  /** durable=false means removal was not persisted and reload would restore the entry. */
  takeEntry: (entryId: string) => { entry: PromptStashEntry | null; durable: boolean };
  /** attached=false means the entry disappeared while encoding, so images could not be saved. */
  finalizeEntryImages: (
    entryId: string,
    images: {
      sourceImageIds: ReadonlyArray<string>;
      attachments: ReadonlyArray<PersistedComposerImageAttachment>;
      droppedImageNames: ReadonlyArray<string>;
      unreadableImageNames: ReadonlyArray<string>;
    },
  ) => { attached: boolean; durable: boolean };
}

export const usePromptStashStore = create<PromptStashStoreState>()((set, get) => ({
  entries: [],
  stashEntry: (entry) => {
    // SCIENT-FORK:START — app windows share the stash; change what is stored, not an old copy.
    adoptStoredEntries();
    const currentEntries = get().entries.filter((candidate) => candidate.id !== entry.id);
    // SCIENT-FORK:END
    // Never discard a stashed prompt to make room; the user decides what to remove.
    if (currentEntries.length >= MAX_STASH_ENTRIES) {
      return { full: true, written: false, durable: false };
    }
    const nextEntries = [entry, ...currentEntries];
    const { written, durable } = persistEntries(nextEntries);
    // Failed writes must not duplicate the intact composer.
    if (!written) {
      return { full: false, written: false, durable: false };
    }
    set(() => ({ entries: nextEntries }));
    return { full: false, written: true, durable };
  },
  takeEntry: (entryId) => {
    // SCIENT-FORK:START — app windows share the stash; change what is stored, not an old copy.
    adoptStoredEntries();
    // SCIENT-FORK:END
    const entries = get().entries;
    const entry = entries.find((candidate) => candidate.id === entryId) ?? null;
    if (!entry) return { entry: null, durable: true };
    const nextEntries = entries.filter((candidate) => candidate.id !== entryId);
    // SCIENT-FORK:START — retry a failed removal on the next write.
    const { written, durable } = persistEntries(nextEntries);
    if (!written) unpersistedTakenEntryIds.add(entryId);
    // SCIENT-FORK:END
    unpersistedFinalizedEntryIds.delete(entryId);
    set(() => ({ entries: nextEntries }));
    return { entry, durable };
  },
  finalizeEntryImages: (entryId, images) => {
    // SCIENT-FORK:START — app windows share the stash; change what is stored, not an old copy.
    adoptStoredEntries();
    // SCIENT-FORK:END
    const entries = get().entries;
    const index = entries.findIndex((candidate) => candidate.id === entryId);
    const existing = index === -1 ? undefined : entries[index];
    if (!existing) return { attached: false, durable: true };
    const keptImageIds = new Set(images.attachments.map((image) => image.id));
    let prompt = existing.prompt;
    for (const id of images.sourceImageIds) {
      if (keptImageIds.has(id)) continue;
      prompt = removeInlineContextReference(
        prompt,
        toKindScopedComposerContextId("image", id),
      ).prompt;
    }
    const nextEntries = [...entries];
    nextEntries[index] = {
      ...existing,
      prompt,
      attachments: images.attachments,
      droppedImageNames: images.droppedImageNames,
      unreadableImageNames: images.unreadableImageNames,
      pendingImageCount: 0,
    };
    const { written, durable } = persistEntries(nextEntries);
    if (!written) unpersistedFinalizedEntryIds.add(entryId);
    set(() => ({ entries: nextEntries }));
    return { attached: true, durable };
  },
}));

{
  try {
    baseStashStorage.removeItem(LEGACY_PROMPT_STASH_STORAGE_KEY);
  } catch {}
  const persisted = readPersistedEntries();
  if (persisted) {
    usePromptStashStore.setState({ entries: persisted });
  }
  // Storage events fire only for other tabs' writes; a null key means storage was cleared.
  if (storageIsDurable && typeof window !== "undefined") {
    window.addEventListener("storage", (event) => {
      if (event.key !== PROMPT_STASH_STORAGE_KEY && event.key !== null) return;
      usePromptStashStore.setState((state) => ({ entries: latestEntries(state.entries) }));
    });
  }
}

// SCIENT-FORK:START — app windows share the stash; adopt the entries other windows wrote.
// Another window's save is readable here before its storage event arrives.
function adoptStoredEntries(): void {
  const local = usePromptStashStore.getState().entries;
  const merged = fromStoredEntries(stashWindowSync.adoptStored(toStoredEntries(local)));
  const entries = latestEntries(merged);
  if (entries !== local) usePromptStashStore.setState({ entries });
}

// Memory was hydrated from one read of storage; mapping its cleanups back gives that read.
function setStoredBaseline(): void {
  stashWindowSync.setBaseline(toStoredEntries(usePromptStashStore.getState().entries));
}

setStoredBaseline();
onStorageKey(PROMPT_STASH_STORAGE_KEY, adoptStoredEntries);
// SCIENT-FORK:END

export function writePromptStashStorageForTest(raw: string): void {
  baseStashStorage.setItem(PROMPT_STASH_STORAGE_KEY, raw);
  usePromptStashStore.setState({ entries: readPersistedEntries() ?? [] });
  // SCIENT-FORK:START — app windows share the stash; memory now reflects what is stored.
  setStoredBaseline();
  // SCIENT-FORK:END
}
