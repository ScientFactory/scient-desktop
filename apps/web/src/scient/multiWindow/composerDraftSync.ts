import type { StoreApi } from "zustand";

import type { ComposerImageAttachment, ComposerThreadDraftState } from "../../composerDraftStore";
import { isComposerDraftImageKey } from "../../lib/composerDraftImageStorage";
import { resolveStorage, type StateStorage } from "../../lib/storage";
import { parseStoredState, sameJson } from "./crossWindowMerge";

const KEYED_SECTIONS = [
  "draftsByThreadKey",
  "draftThreadsByThreadKey",
  "logicalProjectDraftThreadKeyByLogicalProjectKey",
] as const;
const WHOLE_SECTIONS = [
  "stickyModelSelectionByProvider",
  "stickyOptionsByModelByProvider",
  "stickyActiveProvider",
] as const;
type KeyedSection = (typeof KEYED_SECTIONS)[number];
type WholeSection = (typeof WHOLE_SECTIONS)[number];

type ComposerDraftPersistedSections = {
  readonly [Section in KeyedSection]: Readonly<Record<string, unknown>>;
} & { readonly [Section in WholeSection]?: unknown };

interface ComposerDraftMemorySections extends ComposerDraftPersistedSections {
  readonly draftsByThreadKey: Readonly<Record<string, ComposerThreadDraftState>>;
  readonly logicalProjectDraftThreadKeyByLogicalProjectKey: Readonly<Record<string, string>>;
}

type RefreshKeys = Partial<Record<KeyedSection, Set<string>>>;

type ComposerDraftSyncStore<S> = StoreApi<S> & {
  readonly persist: {
    readonly onFinishHydration: (listener: (state: S) => void) => () => void;
    readonly getOptions: () => {
      readonly merge?: ((persisted: unknown, current: S) => S) | undefined;
    };
  };
};

type Entries = Readonly<Record<string, unknown>>;

function entriesOf(value: unknown): Entries {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Entries)
    : {};
}

// The fields excluded by composerDraftContent. An absent setting also replaces its old value.
function draftSettings(value: unknown) {
  const draft = entriesOf(value);
  return {
    modelSelectionByProvider: draft.modelSelectionByProvider,
    activeProvider: draft.activeProvider,
    modelSelectionExplicit: draft.modelSelectionExplicit,
    runtimeMode: draft.runtimeMode,
    interactionMode: draft.interactionMode,
  };
}

function missingImage(attachment: unknown): boolean {
  return isComposerDraftImageKey(entriesOf(attachment).dataUrl);
}

function visibleAttachments(attachments: unknown[]): unknown[] {
  return attachments.some(missingImage)
    ? attachments.filter((image) => !missingImage(image))
    : attachments;
}

// Pending replacements can still hold storage keys after their bytes arrived.
// A write must include the saved bytes or image cleanup will delete them.
function resolvePendingImages(attachments: unknown[], saved: unknown) {
  if (!attachments.some(missingImage)) return attachments;
  const byId = new Map(
    (Array.isArray(saved) ? saved : []).map((item) => [entriesOf(item).id, item]),
  );
  return attachments.flatMap((item) =>
    missingImage(item) ? (byId.get(entriesOf(item).id) ?? []) : [item],
  );
}

function retainsIds(current: unknown, previous: unknown): boolean {
  if (previous === undefined) return true;
  return (
    Array.isArray(previous) &&
    Array.isArray(current) &&
    previous.every((item) => current.some((next) => entriesOf(next).id === entriesOf(item).id))
  );
}

function listsImage(draft: unknown, image: ComposerImageAttachment): boolean {
  return retainsIds(entriesOf(draft).attachments, [image]);
}

function revokeBlobUrl(url: string): void {
  if (url.startsWith("blob:") && typeof URL !== "undefined") URL.revokeObjectURL(url);
}

/** Keeps this window's in-memory attachment objects for entries another window still has. */
function reconcileRemoteComposerDraft(
  previous: ComposerThreadDraftState | undefined,
  hydrated: ComposerThreadDraftState | undefined,
  keepPending: (image: ComposerImageAttachment) => boolean,
  emptyDraft: () => ComposerThreadDraftState,
): ComposerThreadDraftState | undefined {
  // Editing an image replaces its bytes without changing its id. An image without
  // local bytes is still encoding or over quota. Keep its File and leave its cache
  // entry empty so the encoder cannot reuse the old bytes.
  const nextBytes = new Map(hydrated?.persistedAttachments.map(({ id, dataUrl }) => [id, dataUrl]));
  const previousBytes = new Map(
    previous?.persistedAttachments.map(({ id, dataUrl }) => [id, dataUrl]),
  );
  const pending = new Set<string>();
  const previousImages = new Map<string, ComposerImageAttachment>();
  for (const image of previous?.images ?? []) {
    const bytes = previousBytes.get(image.id);
    if (bytes === undefined ? keepPending(image) : bytes === nextBytes.get(image.id)) {
      if (bytes === undefined) pending.add(image.id);
      previousImages.set(image.id, image);
    } else {
      revokeBlobUrl(image.previewUrl);
    }
  }
  if (!previous) return hydrated;
  // Hydration omits picture-only drafts until the separate bytes arrive.
  const next = hydrated ?? (pending.size ? emptyDraft() : undefined);
  if (!next) return undefined;
  const previousFiles = new Map(previous.files.map((file) => [file.id, file]));
  return {
    ...next,
    images: [
      ...next.images.map((image) => previousImages.get(image.id) ?? image),
      ...previous.images.filter(({ id }) => pending.has(id) && !nextBytes.has(id)),
    ],
    persistedAttachments: next.persistedAttachments.filter(({ id }) => !pending.has(id)),
    nonPersistedImageIds: previous.nonPersistedImageIds.filter((id) => pending.has(id)),
    files: next.files.map((file) => {
      const local = previousFiles.get(file.id)?.file;
      return local && !file.file ? { ...file, file: local } : file;
    }),
  };
}

/**
 * App windows share one localStorage but each holds its own draft store. Writes merge
 * per entry: entries this window changed since it last synced take its value, all
 * others keep what storage holds. Other windows' writes are applied to entries this
 * window has not changed, so an entry being edited here is never replaced.
 */
export function createComposerDraftCrossWindowSync<
  P extends ComposerDraftPersistedSections,
>(options: {
  readonly storage: Partial<StateStorage> | null | undefined;
  readonly key: string;
  readonly version: number;
  readonly clearedKeys: ReadonlySet<string>;
  readonly emptyDraft: () => ComposerThreadDraftState;
  readonly hasLiveContent: (draft: ComposerThreadDraftState | undefined) => boolean;
  readonly hasContent: (draft: P["draftsByThreadKey"][string]) => boolean;
  /** Restore image references before comparing drafts, and commit image bytes with the main key. */
  readonly restore: (state: P) => ReadonlySet<string>;
  readonly write: (name: string, text: string) => void;
}) {
  // Unwrapped, unlike resolveStorage: a failed read must reach mergeForWrite, and the
  // caller's storage adapter handles failed writes.
  const baseStorage: StateStorage =
    typeof options.storage?.getItem === "function" &&
    typeof options.storage.setItem === "function" &&
    typeof options.storage.removeItem === "function"
      ? (options.storage as StateStorage)
      : resolveStorage(options.storage);
  const dirty = Object.fromEntries(
    KEYED_SECTIONS.map((section) => [section, new Set<string>()]),
  ) as Record<KeyedSection, Set<string>>;
  // Hydration cleanup and upload release only remove the version this window saw.
  const deleteIfUnchanged = Object.fromEntries(
    KEYED_SECTIONS.map((section) => [section, new Set<string>()]),
  ) as Record<KeyedSection, Set<string>>;
  const dirtyWhole = new Set<WholeSection>();
  // The persisted value each untouched entry in memory reflects.
  const synced = Object.fromEntries(
    KEYED_SECTIONS.map((section) => [section, new Map<string, unknown>()]),
  ) as Record<KeyedSection, Map<string, unknown>>;
  const syncedWhole = new Map<WholeSection, unknown>();
  // Partialize can drop an entry without its memory reference changing (an open preview closed).
  let lastOurs: P | null = null;
  let pullFromStorage: ((only?: RefreshKeys, stored?: P | null) => void) | undefined;
  let hydrationState: P | null = null;
  let missingImages: ReadonlySet<string> = new Set();
  let lastSeen: { raw: string; state: P | null } | null = null;
  let pendingWrite: {
    ours: P;
    merged: P;
    mode: "full" | "merge" | "unchanged";
    dirty: Record<KeyedSection, string[]>;
    dirtyWhole: WholeSection[];
  } | null = null;

  // The image reads are part of hydration. Reading them a second time can see a picture
  // that was unavailable on the first read and mistake its absence in memory for a deletion.
  function restoreHydration(raw: string, parsed: { state: P; version?: number } | null) {
    if (!parsed?.state) return new Set<string>();
    const missing = options.restore(parsed.state);
    if (parsed.version === options.version) {
      hydrationState = parsed.state;
      lastSeen = { raw, state: hydrationState };
      missingImages = missing;
    }
    return missing;
  }

  function parseStored(raw: unknown): P | null {
    if (typeof raw !== "string") return null;
    if (lastSeen?.raw === raw) return lastSeen.state;
    const state = parseStoredState(raw, options.version) as P | null;
    missingImages = state ? options.restore(state) : new Set();
    lastSeen = { raw, state };
    return state;
  }

  /** Throws when storage cannot be read. */
  function readStoredOrThrow(): P | null {
    return parseStored(baseStorage.getItem(options.key));
  }

  function readStored(): P | null {
    try {
      return readStoredOrThrow();
    } catch {
      return null;
    }
  }

  function markThreadKey(threadKey: string | undefined): void {
    if (threadKey === undefined) return;
    for (const section of ["draftsByThreadKey", "draftThreadsByThreadKey"] as const) {
      dirty[section].add(threadKey);
      deleteIfUnchanged[section].delete(threadKey);
    }
  }

  function clearSyncState(): void {
    for (const section of KEYED_SECTIONS) {
      dirty[section].clear();
      deleteIfUnchanged[section].clear();
      synced[section].clear();
    }
    dirtyWhole.clear();
    syncedWhole.clear();
  }

  function takeBaseline(ours: P): void {
    clearSyncState();
    const stored = hydrationState;
    hydrationState = null;
    for (const section of KEYED_SECTIONS) {
      const own = entriesOf(ours[section]);
      const persisted = entriesOf(stored?.[section]);
      for (const [key, value] of Object.entries(persisted)) {
        synced[section].set(key, value);
        if (!Object.hasOwn(own, key)) {
          // An image-only draft may still be waiting for a separate storage event.
          const attachments = entriesOf(value).attachments;
          if (
            section === "draftsByThreadKey" &&
            Array.isArray(attachments) &&
            attachments.some(missingImage)
          ) {
            continue;
          }
          dirty[section].add(key);
          deleteIfUnchanged[section].add(key);
        }
      }
      for (const key of Object.keys(own)) {
        if (!stored || !Object.hasOwn(persisted, key)) dirty[section].add(key);
      }
    }
    for (const section of WHOLE_SECTIONS) syncedWhole.set(section, stored?.[section]);
    lastOurs = ours;
  }

  function locallyChangedKeys(ours: P, section: KeyedSection): string[] {
    const keys = new Set(dirty[section]);
    const own = entriesOf(ours[section]);
    const previous = entriesOf(lastOurs?.[section]);
    for (const key of new Set([...Object.keys(own), ...Object.keys(previous)])) {
      if (Object.hasOwn(own, key) !== Object.hasOwn(previous, key)) keys.add(key);
    }
    return [...keys];
  }

  function hasContent(value: unknown): value is Entries & { attachments: unknown[] } {
    const draft = entriesOf(value);
    return (
      typeof draft.prompt === "string" &&
      Array.isArray(draft.attachments) &&
      options.hasContent(value as P["draftsByThreadKey"][string])
    );
  }

  function onlySettingsChanged(previous: unknown, saved: unknown) {
    if (sameJson(previous, saved)) return false;
    // A setting may be the first saved entry while the first message is uploading.
    if (!hasContent(previous)) return !hasContent(saved);
    return sameJson({ ...previous, ...draftSettings(saved) }, saved);
  }

  function settingsAfterClear(key: string, saved: unknown) {
    return options.clearedKeys.has(key) &&
      onlySettingsChanged(synced.draftsByThreadKey.get(key), saved)
      ? draftSettings(saved)
      : null;
  }

  function mergeDraft(key: string, own: unknown, baseline: unknown, stored: unknown) {
    const draft = entriesOf(own);
    const previous = entriesOf(baseline);
    const saved = entriesOf(stored);
    if (!hasContent(draft)) return own;
    const useSavedSettings =
      onlySettingsChanged(previous, saved) &&
      sameJson(draftSettings(draft), draftSettings(previous));
    if (!hasContent(previous))
      return useSavedSettings ? { ...draft, ...draftSettings(saved) } : own;
    const images = visibleAttachments(previous.attachments);
    // A window may have hydrated only the available images. Compare the whole
    // local list so removing one of several pending replacements counts as an edit.
    const unchangedImages =
      sameJson(draft.attachments, images) ||
      (images !== previous.attachments && sameJson(draft.attachments, previous.attachments));
    const cleared = options.clearedKeys.has(key);
    // An encoder or upload finished while another window edited the draft. Only
    // carry those records over when both versions still describe the same draft.
    // Removing an attachment could leave an inline reference in the newer text.
    if (
      !cleared &&
      hasContent(saved) &&
      sameJson(saved.attachments, previous.attachments) &&
      sameJson(saved.files, previous.files) &&
      sameJson({ ...draft, attachments: previous.attachments, files: previous.files }, previous) &&
      retainsIds(draft.attachments, images) &&
      retainsIds(draft.files, previous.files)
    ) {
      return {
        ...saved,
        attachments: unchangedImages ? saved.attachments : draft.attachments,
        files: draft.files,
      };
    }
    // A prompt edit must not restore a picture another window removed or replaced.
    const attachments =
      unchangedImages && (images.length > 0 || !cleared)
        ? (saved.attachments ?? [])
        : resolvePendingImages(draft.attachments, saved.attachments);
    const next = attachments === draft.attachments ? draft : { ...draft, attachments };
    return useSavedSettings ? { ...next, ...draftSettings(saved) } : next;
  }

  /** Throws when storage cannot be read: a full write then could drop other windows' drafts. */
  function mergeForWrite(
    partialize: (baseline: P | null, stored: P | null) => P,
    savingFallback: (key: string) => boolean,
  ): P {
    const stored = readStoredOrThrow();
    const ours = partialize(lastOurs, stored);
    if (!pullFromStorage) return ours;
    const snapshot = {
      dirty: Object.fromEntries(
        KEYED_SECTIONS.map((section) => [section, locallyChangedKeys(ours, section)]),
      ) as Record<KeyedSection, string[]>,
      dirtyWhole: [...dirtyWhole],
    };
    if (!stored) {
      pendingWrite = { ours, merged: ours, mode: "full", ...snapshot };
      return ours;
    }
    // Keep a skipped fallback dirty until release. Neither a repeated event nor the
    // refresh for an unrelated undo should put the sending message back in the editor.
    snapshot.dirty.draftsByThreadKey = snapshot.dirty.draftsByThreadKey.filter((key) => {
      if (!savingFallback(key)) return true;
      const previous = synced.draftsByThreadKey.get(key);
      const saved = entriesOf(stored.draftsByThreadKey)[key];
      return sameJson(previous, saved) || onlySettingsChanged(previous, saved);
    });
    const merged: Record<string, unknown> = { ...ours };
    let changed = false;
    for (const section of KEYED_SECTIONS) {
      const own = entriesOf(ours[section]);
      const savedEntries = entriesOf(stored[section]);
      const next: Record<string, unknown> = { ...savedEntries };
      for (const key of snapshot.dirty[section]) {
        const previous = synced[section].get(key);
        // An undo is unedited. Cleanup yields to a newer save even when model settings remain.
        if (sameJson(own[key], previous)) continue;
        if (deleteIfUnchanged[section].has(key) && !sameJson(next[key], previous)) {
          if (section !== "draftsByThreadKey") continue;
          const settings = settingsAfterClear(key, next[key]);
          if (!settings) continue;
          if (Object.values(settings).some((value) => value !== undefined)) {
            next[key] = { prompt: "", attachments: [], ...settings };
          } else {
            delete next[key];
          }
          continue;
        }
        if (!Object.hasOwn(own, key)) {
          delete next[key];
          continue;
        }
        if (section === "draftsByThreadKey") {
          next[key] = mergeDraft(key, own[key], previous, next[key]);
          continue;
        }
        next[key] = own[key];
      }
      merged[section] = next;
      changed ||= snapshot.dirty[section].some((key) => !sameJson(next[key], savedEntries[key]));
    }
    for (const section of WHOLE_SECTIONS) {
      merged[section] = dirtyWhole.has(section) ? ours[section] : stored[section];
      changed ||= !sameJson(merged[section], stored[section]);
    }
    pendingWrite = {
      ours,
      merged: merged as P,
      mode: changed ? "merge" : "unchanged",
      ...snapshot,
    };
    return merged as P;
  }

  function commitWrite(write: NonNullable<typeof pendingWrite>, raw: string): void {
    if (write.mode !== "unchanged") lastSeen = { raw, state: write.merged };
    lastOurs = write.ours;
    const refresh: RefreshKeys = {};
    for (const section of KEYED_SECTIONS) {
      const own = entriesOf(write.ours[section]);
      const keys =
        write.mode === "full"
          ? new Set([...synced[section].keys(), ...dirty[section], ...Object.keys(own)])
          : write.dirty[section];
      for (const key of keys) {
        // An undo, a paired session or merged pictures can leave memory behind storage.
        if (!sameJson(own[key], entriesOf(write.merged[section])[key])) {
          (refresh[section] ??= new Set()).add(key);
        }
        dirty[section].delete(key);
        deleteIfUnchanged[section].delete(key);
        if (Object.hasOwn(own, key)) synced[section].set(key, own[key]);
        else synced[section].delete(key);
      }
    }
    for (const section of write.mode === "full" ? WHOLE_SECTIONS : write.dirtyWhole) {
      dirtyWhole.delete(section);
      syncedWhole.set(section, write.ours[section]);
    }
    if (Object.keys(refresh).length) queueMicrotask(() => pullFromStorage?.(refresh));
  }

  const storage: StateStorage = {
    getItem: (name) => {
      if (name === options.key) hydrationState = null;
      return baseStorage.getItem(name);
    },
    setItem: (name, value) => {
      const write = name === options.key ? pendingWrite : null;
      pendingWrite = null;
      // Writing back only what this window read can undo another window's newer save, which
      // reaches this window's localStorage a moment after it lands.
      if (write?.mode !== "unchanged") options.write(name, value);
      if (write) commitWrite(write, value);
    },
    removeItem: (name) => {
      baseStorage.removeItem(name);
      if (name === options.key) {
        lastOurs = null;
        lastSeen = null;
        pendingWrite = null;
      }
    },
  };

  function attach<S extends ComposerDraftMemorySections>(
    store: ComposerDraftSyncStore<S>,
    partialize: (state: S, baseline?: P | null, stored?: P | null) => P,
  ): void {
    const hydrate = (persisted: unknown, current: S): S =>
      store.persist.getOptions().merge?.(persisted, current) ?? current;
    let applyingRemote = false;

    pullFromStorage = (only, stored = readStored()): void => {
      if (!stored) return;
      const current = store.getState();
      // A remapped project may point to a session this window has never seen.
      if (only) {
        for (const project of only.logicalProjectDraftThreadKeyByLogicalProjectKey ?? []) {
          const key = entriesOf(stored.logicalProjectDraftThreadKeyByLogicalProjectKey)[project];
          if (typeof key === "string") {
            (only.draftThreadsByThreadKey ??= new Set()).add(key);
            (only.draftsByThreadKey ??= new Set()).add(key);
          }
        }
      }
      const before = partialize(current, lastOurs, stored);
      for (const section of KEYED_SECTIONS) {
        for (const key of locallyChangedKeys(before, section)) dirty[section].add(key);
      }
      lastOurs = before;
      const changed = Object.fromEntries(
        KEYED_SECTIONS.map((section) => [section, [] as string[]]),
      ) as Record<KeyedSection, string[]>;
      const draftsToHydrate: Record<string, unknown> = {};
      let anyChanged = false;
      for (const section of KEYED_SECTIONS) {
        const remote = entriesOf(stored[section]);
        const keys = only
          ? (only[section] ?? [])
          : new Set([...Object.keys(remote), ...synced[section].keys()]);
        for (const key of keys) {
          if (sameJson(remote[key], synced[section].get(key))) continue;
          if (dirty[section].has(key) && !deleteIfUnchanged[section].has(key)) continue;
          // A settings change does not put a cleared message back. Keep the release
          // pending until the fallback is removed from storage, even on a late event.
          const settings =
            section === "draftsByThreadKey" &&
            !options.hasLiveContent(current.draftsByThreadKey[key])
              ? settingsAfterClear(key, remote[key])
              : null;
          if (!settings) {
            dirty[section].delete(key);
            deleteIfUnchanged[section].delete(key);
          }
          if (section === "draftsByThreadKey" && Object.hasOwn(remote, key)) {
            draftsToHydrate[key] = settings
              ? { prompt: "", attachments: [], ...settings }
              : remote[key];
          }
          changed[section].push(key);
          anyChanged = true;
        }
      }
      const changedWhole = only
        ? []
        : WHOLE_SECTIONS.filter(
            (section) =>
              !dirtyWhole.has(section) && !sameJson(stored[section], syncedWhole.get(section)),
          );
      if (!anyChanged && changedWhole.length === 0) return;

      const remoteDrafts = entriesOf(stored.draftsByThreadKey);
      const hydrated = hydrate(
        {
          ...stored,
          draftsByThreadKey: draftsToHydrate,
        },
        current,
      );
      const patch: Record<string, unknown> = {};
      for (const section of KEYED_SECTIONS) {
        if (changed[section].length === 0) continue;
        const next: Record<string, unknown> = { ...current[section] };
        for (const key of changed[section]) {
          const value =
            section === "draftsByThreadKey"
              ? reconcileRemoteComposerDraft(
                  current.draftsByThreadKey[key],
                  hydrated.draftsByThreadKey[key],
                  // The reference arrives before the bytes. A replacement follows its
                  // saved id, while a new local picture can survive a remote text edit.
                  (image) =>
                    listsImage(draftsToHydrate[key], image) ||
                    (options.hasLiveContent(hydrated.draftsByThreadKey[key]) &&
                      !listsImage(synced.draftsByThreadKey.get(key), image)),
                  options.emptyDraft,
                )
              : hydrated[section][key];
          if (value === undefined) delete next[key];
          else next[key] = value;
        }
        patch[section] = next;
      }
      for (const section of changedWhole) patch[section] = hydrated[section];
      applyingRemote = true;
      try {
        store.setState(patch as Partial<S>);
      } finally {
        applyingRemote = false;
      }
      // Encoding may still be using a local File. Its fallback bytes must come from
      // the version just pulled, without changing the baseline for unrelated edits.
      const drafts = { ...before.draftsByThreadKey };
      for (const key of changed.draftsByThreadKey) {
        if (Object.hasOwn(remoteDrafts, key)) drafts[key] = remoteDrafts[key];
        else delete drafts[key];
      }
      lastOurs = partialize(store.getState(), { ...before, draftsByThreadKey: drafts }, stored);
      for (const section of KEYED_SECTIONS) {
        const remote = entriesOf(stored[section]);
        for (const key of changed[section]) {
          if (Object.hasOwn(remote, key)) synced[section].set(key, remote[key]);
          else synced[section].delete(key);
        }
      }
      for (const section of changedWhole) syncedWhole.set(section, stored[section]);
    };

    const markChangedKeys = (
      next: Entries,
      previous: Entries,
      mark: (key: string, nextValue: unknown, previousValue: unknown) => void,
    ): void => {
      if (next === previous) return;
      for (const key of new Set([...Object.keys(next), ...Object.keys(previous)])) {
        if (next[key] !== previous[key]) mark(key, next[key], previous[key]);
      }
    };

    // Drafts track changes by identity; stringifying image data URLs per change costs too much.
    store.subscribe((next, previous) => {
      if (applyingRemote) return;
      markChangedKeys(next.draftsByThreadKey, previous.draftsByThreadKey, markThreadKey);
      markChangedKeys(
        next.draftThreadsByThreadKey,
        previous.draftThreadsByThreadKey,
        markThreadKey,
      );
      markChangedKeys(
        next.logicalProjectDraftThreadKeyByLogicalProjectKey,
        previous.logicalProjectDraftThreadKeyByLogicalProjectKey,
        (key, nextValue, previousValue) => {
          dirty.logicalProjectDraftThreadKeyByLogicalProjectKey.add(key);
          deleteIfUnchanged.logicalProjectDraftThreadKeyByLogicalProjectKey.delete(key);
          // A mapping decides whether partialize keeps its draft session.
          markThreadKey(typeof nextValue === "string" ? nextValue : undefined);
          markThreadKey(typeof previousValue === "string" ? previousValue : undefined);
        },
      );
      for (const section of WHOLE_SECTIONS) {
        if (next[section] !== previous[section]) dirtyWhole.add(section);
      }
    });
    store.persist.onFinishHydration((state) => takeBaseline(partialize(state)));
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("storage", ({ key }) => {
        // The text is written first to free space when migrating inline pictures. A late
        // picture changes the resolved draft even though the text has not changed.
        if (key !== options.key) {
          if (!key || !missingImages.has(key)) return;
          lastSeen = null;
        }
        pullFromStorage?.();
      });
    }
    takeBaseline(partialize(store.getState()));
  }

  function releaseFallback(key: string) {
    dirty.draftsByThreadKey.add(key);
    deleteIfUnchanged.draftsByThreadKey.add(key);
  }

  function refreshDraft(key: string) {
    const stored = readStored();
    // A failed write is still dirty. Its attempted image bytes must not become the baseline.
    if (
      stored &&
      (!dirty.draftsByThreadKey.has(key) || deleteIfUnchanged.draftsByThreadKey.has(key)) &&
      !sameJson(entriesOf(stored.draftsByThreadKey)[key], synced.draftsByThreadKey.get(key))
    ) {
      pullFromStorage?.({ draftsByThreadKey: new Set([key]) }, stored);
    }
    return stored;
  }

  return {
    storage,
    mergeForWrite,
    attach,
    readStored,
    restoreHydration,
    releaseFallback,
    refreshDraft,
  };
}
